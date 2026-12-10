import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Json } from "./types";

// The private relations are intentionally absent from the browser API schema.
type PayrollFunctions = {
  historical_attendance_request: {
    Args: {
      p_site: string;
      p_month: string;
      p_action: string;
      p_rows?: Json;
      p_overtime_reviewed?: boolean;
    };
    Returns: Json;
  };
  payroll_request: { Args: { site: string; operation: string; payload?: Json }; Returns: Json };
  payroll_store: {
    Args: {
      site: string;
      worker: string;
      period: string;
      fingerprint: string;
      result: Json;
      approve: boolean;
      expected_revision: number | null;
      actor: string;
    };
    Returns: Json;
  };
};
type PayrollDatabase = Omit<Database, "public"> & {
  public: Omit<Database["public"], "Functions"> & {
    Functions: Database["public"]["Functions"] & PayrollFunctions;
  };
};
export function withPayroll(client: SupabaseClient<Database>) {
  return client as unknown as SupabaseClient<PayrollDatabase>;
}
