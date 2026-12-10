import type { SupabaseClient } from "@supabase/supabase-js";

import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";

export const EMPLOYEE_STATUS_LABELS = {
  active: "Active",
  inactive: "Inactive",
  archived: "Archived",
} as const;
export type EmployeeStatus = keyof typeof EMPLOYEE_STATUS_LABELS;
export type EmployeeAction = "review_delete" | "delete" | "archive" | "activate" | "deactivate";
export type EmployeeActionResult = {
  employee_id: string;
  outcome: EmployeeStatus | "blocked" | "eligible" | "deleted" | "unchanged";
  message: string | null;
};

type EmployeeRpcDatabase = {
  public: Omit<Database["public"], "Functions"> & {
    Functions: Database["public"]["Functions"] & {
      manage_site_employees: {
        Args: {
          p_site: string;
          p_employee_ids: string[];
          p_action: EmployeeAction;
          p_confirmed: boolean;
        };
        Returns: EmployeeActionResult[];
      };
    };
  };
};

export async function manageSiteEmployees(
  site: string,
  ids: string[],
  action: EmployeeAction,
  confirmed = false,
) {
  const client = supabase as unknown as SupabaseClient<EmployeeRpcDatabase>;
  const results: EmployeeActionResult[] = [];
  for (let start = 0; start < ids.length; start += 500) {
    const batch = ids.slice(start, start + 500);
    const { data, error } = await client.rpc("manage_site_employees", {
      p_site: site,
      p_employee_ids: batch,
      p_action: action,
      p_confirmed: confirmed,
    });
    if (error) {
      const message =
        error.code === "42501"
          ? "Your account cannot perform this action at the selected site."
          : error.code === "PGRST202"
            ? "Employee management is awaiting the latest database update."
            : "The server could not confirm this change. Refresh the list before retrying.";
      return { results, error: message };
    }
    results.push(...data);
  }
  return { results, error: null };
}
