import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Json } from "./types";

// The private relations are intentionally absent from the browser API schema.
type PayrollFunctions = {
  decide_site_employee_overtime: {
    Args: {
      p_site: string;
      p_worker: string;
      p_day: string;
      p_minutes: number;
      p_status: string;
      p_reason: string;
    };
    Returns: undefined;
  };
  site_employee_work_policies: {
    Args: { p_site: string; p_from: string; p_to: string };
    Returns: Json;
  };
  save_employee_work_policy: {
    Args: { p_site: string; p_employees: string[]; p_effective: string; p_policy: Json };
    Returns: number;
  };
  submit_site_shift_attendance: {
    Args: Database["public"]["Functions"]["submit_attendance"]["Args"] & {
      _shift_type: "day" | "night";
      _work_date: string;
    };
    Returns: Json;
  };
  payroll_monthly_register_days: {
    Args: { p_site: string; p_month: string; p_workers: string[] };
    Returns: Json;
  };
  manual_attendance_permission: {
    Args: { p_site: string; p_user?: string; p_enabled?: boolean };
    Returns: Json;
  };
  payroll_review_register: {
    Args: {
      p_site: string;
      p_month: string;
      p_offset?: number;
      p_search?: string;
      p_team?: string;
      p_category?: string;
      p_summary?: boolean;
    };
    Returns: Json;
  };
  payroll_import_reviewed_rows: {
    Args: { p_site: string; p_payload: Json };
    Returns: Json;
  };
  monthly_salary_workbook: {
    Args: { p_site: string; p_month: string; p_after?: string };
    Returns: Json;
  };
  head_office_attendance: {
    Args: { p_site: string; p_day: string; p_action: string; p_rows?: Json };
    Returns: Json;
  };
  head_office_report: {
    Args: { p_site: string; p_from: string; p_to: string; p_after?: string; p_worker?: string };
    Returns: Json;
  };
  save_head_office_schedule: {
    Args: { p_site: string; p_effective: string; p_schedule: Json };
    Returns: undefined;
  };
  manual_salary_inputs: {
    Args: { p_actor: string; p_site: string; p_worker: string; p_date: string };
    Returns: Json;
  };
  reviewed_attendance_days: {
    Args: {
      p_site: string;
      p_from: string;
      p_to: string;
      p_worker?: string;
      p_after_date?: string;
      p_after_worker?: string;
    };
    Returns: Json;
  };
  historical_salary_totals: {
    Args: { p_site: string; p_month: string };
    Returns: Json;
  };
  save_site_shift_policy: {
    Args: { p_site: string; p_effective: string; p_policy: Json };
    Returns: undefined;
  };
  review_saved_attendance_shifts: {
    Args: {
      p_site: string;
      p_day: string;
      p_ids?: string[];
      p_shift?: "day" | "night";
      p_reason?: string;
    };
    Returns: Json;
  };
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
  salary_eligibility_request: {
    Args: { p_site: string; p_action: string; p_payload?: Json };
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
