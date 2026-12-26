import { useQuery } from "@tanstack/react-query";

import { useSiteOffice } from "@/components/site-office/context";
import { supabase } from "@/integrations/supabase/client";
import { withPayroll } from "@/integrations/supabase/payroll-database";
import type { Json } from "@/integrations/supabase/types";

export const CAPABILITIES = [
  "view",
  "structures",
  "policies",
  "import",
  "advances",
  "adjustments",
  "generate",
  "approve",
  "payments",
  "reports",
  "export",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export async function requestPayroll<T>(site: string, operation: string, payload: Json = {}) {
  const { data, error } = await withPayroll(supabase).rpc("payroll_request", {
    site,
    operation,
    payload,
  });
  if (error) throw new Error(error.message);
  return data as unknown as T;
}

export type SalaryEligibility = { eligible: boolean; effectiveFrom: string };

export async function requestSalaryEligibility<T>(
  site: string,
  action: string,
  payload: Json = {},
) {
  const { data, error } = await withPayroll(supabase).rpc("salary_eligibility_request", {
    p_site: site,
    p_action: action,
    p_payload: payload,
  });
  if (error) throw new Error(error.message);
  return data as unknown as T;
}

export async function requestPayrollRegister<T>(args: {
  p_site: string;
  p_month: string;
  p_offset?: number;
  p_search?: string;
  p_team?: string;
  p_category?: string;
  p_summary?: boolean;
}) {
  const { data, error } = await withPayroll(supabase).rpc("payroll_review_register", args);
  if (error) throw new Error(error.message);
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    (args.p_summary ? !("net" in data) : !Array.isArray(data["workers"]))
  ) {
    throw new Error(
      "Could not load the salary register. Try again or ask your administrator to check the database version.",
    );
  }
  return data as unknown as T;
}

export type SalaryImportOutcome = {
  index: number;
  status: "saved" | "already_saved" | "failed";
  reason?: string;
};

export async function requestPartialSalaryImport(site: string, payload: Json) {
  const { data, error } = await withPayroll(supabase).rpc("payroll_import_reviewed_rows", {
    p_site: site,
    p_payload: payload,
  });
  if (error) throw new Error(error.message);
  return data as unknown as SalaryImportOutcome[];
}

export function usePayrollAccess() {
  const { access, site } = useSiteOffice();
  return useQuery({
    queryKey: ["payroll", access.userId, site?.id, "access"],
    enabled: !!site?.id && !!access.userId,
    queryFn: () =>
      requestPayroll<{ developer: boolean; capabilities: Capability[] }>(site!.id, "access"),
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 30_000,
    retry: false,
  });
}

export function usePayrollScope() {
  const { access, site } = useSiteOffice();
  return ["payroll", access.userId, site?.id] as const;
}

export function useEligibilityHistory(site: string, employee: string, enabled: boolean) {
  const scope = usePayrollScope();
  return useQuery({
    queryKey: [...scope, site, "eligibilityHistory", employee],
    queryFn: () =>
      requestSalaryEligibility<SalaryEligibility[]>(site, "history", { employeeId: employee }),
    enabled,
    gcTime: 0,
    retry: false,
  });
}
