import { supabase } from "@/integrations/supabase/client";
import { withPayroll } from "@/integrations/supabase/payroll-database";
import type { GpsReading } from "@/components/site-office/use-gps";
import type { DayEvents } from "./attendance-rules";
import type { HistoricalAttendanceRow, HistoricalHours } from "./payroll/historical-types";

export function punchMinutes({ mi, mo, ai, fo }: DayEvents) {
  const values = [mi, mo, ai, fo].filter((time): time is number => time !== null);
  if (
    !values.length ||
    (mi === null) !== (mo === null) ||
    (ai === null) !== (fo === null) ||
    values.some(
      (value, index) =>
        !Number.isInteger(value) ||
        value < 0 ||
        value >= 1440 ||
        (index > 0 && value < values[index - 1]!),
    ) ||
    (mi !== null && mo === mi) ||
    (ai !== null && fo === ai)
  )
    return null;
  return (mi !== null && mo !== null ? mo - mi : 0) + (ai !== null && fo !== null ? fo - ai : 0);
}

export type ReviewedDay = HistoricalHours & {
  employeeId: string;
  date: string;
  attendanceEmployee?: { name: string; code: string };
};

export async function fetchReviewedDays(
  site: string,
  from: string,
  to: string,
  employeeId?: string,
) {
  const out: ReviewedDay[] = [];
  for (;;) {
    const last = out.at(-1);
    const { data, error } = await withPayroll(supabase).rpc("reviewed_attendance_days", {
      p_site: site,
      p_from: from,
      p_to: to,
      ...(employeeId ? { p_worker: employeeId } : {}),
      ...(last ? { p_after_date: last.date, p_after_worker: last.employeeId } : {}),
    });
    if (error?.code === "PGRST202") return []; // The previous server remains usable during rollout.
    if (error) throw new Error(error.message);
    const page = data as ReviewedDay[];
    out.push(...page);
    if (page.length < 1000) return out;
  }
}

export async function fetchManualRoster(site: string, date: string) {
  const { data, error } = await withPayroll(supabase).rpc("historical_attendance_request", {
    p_site: site,
    p_month: `${date.slice(0, 7)}-01`,
    p_action: "manual_roster",
  });
  if (error) throw new Error(error.message);
  return data as { id: string; name: string; code: string; teamId: string | null }[];
}

export async function submitManualAttendance(
  site: string,
  date: string,
  rows: HistoricalAttendanceRow[],
  check: boolean,
  location?: GpsReading,
) {
  const { data, error } = await withPayroll(supabase).rpc("historical_attendance_request", {
    p_site: site,
    p_month: `${date.slice(0, 7)}-01`,
    p_rows: rows.map((row, index) =>
      index === 0 && location ? { ...row, location: { ...location } } : row,
    ),
    p_action: check ? "manual_check" : "manual_save",
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function fetchHistoricalSalaryTotals(site: string, month: string) {
  const { data, error } = await withPayroll(supabase).rpc("historical_salary_totals", {
    p_site: site,
    p_month: month,
  });
  if (error) throw new Error(error.message);
  return data as { employees: number; net: string; gross: string | null; grossKnown: number };
}
