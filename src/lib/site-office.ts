// Reads and small helpers for the Site Office. Every read goes through the signed-in
// person's own access, so the database decides which sites and workers come back.
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import {
  NO_EVENTS,
  dayContext,
  dhakaNow,
  minutesOnDate,
  rulesForDate,
  summarizeDay,
  type DayEvents,
  type DaySummary,
} from "./attendance-rules";

export type Site = Tables<"sites">;
export type Employee = Tables<"employees">;
export type Team = Tables<"teams">;
export type Holiday = Tables<"holidays">;
export type Leave = Tables<"leave_requests">;
export type Correction = Tables<"attendance_corrections">;
export type Batch = Tables<"attendance_batches">;
export type PolicyVersion = Tables<"site_policy_versions">;
export type OvertimeDecision = Tables<"overtime_approvals">;
export interface StaffMember {
  user_id: string;
  full_name: string;
  role: string;
  site_ids: string[];
}

export const soKeys = {
  all: ["site-office"] as const,
  sites: ["site-office", "sites"] as const,
  staff: ["site-office", "staff"] as const,
  employees: (siteId: string) => ["site-office", "employees", siteId] as const,
  teams: (siteId: string) => ["site-office", "teams", siteId] as const,
  calendar: (siteId: string, from: string, to: string) =>
    ["site-office", "calendar", siteId, from, to] as const,
  days: (siteId: string, from: string, to: string) =>
    ["site-office", "days", siteId, from, to] as const,
  batches: (siteId: string, from: string, to: string) =>
    ["site-office", "batches", siteId, from, to] as const,
  corrections: (siteId: string) => ["site-office", "corrections", siteId] as const,
  leaves: (siteId: string) => ["site-office", "leaves", siteId] as const,
  holidays: ["site-office", "holidays"] as const,
  overtime: (siteId: string, from: string, to: string) =>
    ["site-office", "overtime", siteId, from, to] as const,
};

interface Result<T> {
  data: T | null;
  error: { message: string } | null;
}
export function unwrap<T>(result: Result<T>): T {
  if (result.error) throw new Error(result.error.message);
  return result.data as T;
}
/** Reads every row of a list in pages, because one request returns at most 1,000 rows. */
async function allRows<T>(
  page: (from: number, to: number) => PromiseLike<Result<T[]>>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const rows = unwrap(await page(from, from + 999));
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

export const fetchSites = async (): Promise<Site[]> =>
  unwrap(await supabase.from("sites").select("*").order("name"));
export const fetchEmployees = (siteId: string): Promise<Employee[]> =>
  allRows((a, b) =>
    supabase
      .from("employees")
      .select("*")
      .eq("site_id", siteId)
      .order("full_name")
      .order("id")
      .range(a, b),
  );
export const fetchTeams = async (siteId: string): Promise<Team[]> =>
  unwrap(await supabase.from("teams").select("*").eq("site_id", siteId).order("name"));
export const fetchStaff = async (): Promise<StaffMember[]> =>
  unwrap(await supabase.rpc("staff_directory"));
export const fetchHolidays = async (): Promise<Holiday[]> =>
  unwrap(await supabase.from("holidays").select("*").order("day", { ascending: false }).limit(500));
export const fetchLeaves = (siteId: string): Promise<Leave[]> =>
  allRows((a, b) =>
    supabase
      .from("leave_requests")
      .select("*")
      .eq("site_id", siteId)
      .order("start_date", { ascending: false })
      .order("id")
      .range(a, b),
  );
export const fetchCorrections = async (siteId: string): Promise<Correction[]> =>
  unwrap(
    await supabase
      .from("attendance_corrections")
      .select("*")
      .eq("site_id", siteId)
      .order("requested_at", { ascending: false })
      .limit(300),
  );
export const fetchBatches = (siteId: string, from: string, to: string): Promise<Batch[]> =>
  allRows((a, b) =>
    supabase
      .from("attendance_batches")
      .select("*")
      .eq("site_id", siteId)
      .gte("work_date", from)
      .lte("work_date", to)
      .order("submitted_at", { ascending: false })
      .order("id")
      .range(a, b),
  );
export const fetchOvertimeDecisions = (
  siteId: string,
  from: string,
  to: string,
): Promise<OvertimeDecision[]> =>
  allRows((a, b) =>
    supabase
      .from("overtime_approvals")
      .select("*")
      .eq("site_id", siteId)
      .gte("work_date", from)
      .lte("work_date", to)
      .order("id")
      .range(a, b),
  );

export interface DayRow extends DayEvents {
  employeeId: string;
  date: string;
  corrected: boolean;
}
/** Each worker's four recorded times per day, with approved corrections already applied by the server. */
export async function fetchDays(
  from: string,
  to: string,
  siteId: string,
  employeeId?: string,
): Promise<DayRow[]> {
  const raw = unwrap(
    await supabase.rpc(
      "attendance_days",
      employeeId
        ? { _from: from, _to: to, _site_id: siteId, _employee_id: employeeId }
        : { _from: from, _to: to, _site_id: siteId },
    ),
  );
  if (!Array.isArray(raw)) return [];
  const out: DayRow[] = [];
  for (const r of raw) {
    if (!Array.isArray(r) || typeof r[0] !== "string" || typeof r[1] !== "string") continue;
    const date = r[1];
    const m = (v: unknown) => (typeof v === "number" ? minutesOnDate(v, date) : null);
    out.push({
      employeeId: r[0],
      date,
      mi: m(r[2]),
      mo: m(r[3]),
      ai: m(r[4]),
      fo: m(r[5]),
      corrected: r[6] === true,
    });
  }
  return out;
}

export interface Calendar {
  versions: PolicyVersion[];
  holidays: Holiday[];
  leaves: Leave[];
}
export async function fetchCalendar(siteId: string, from: string, to: string): Promise<Calendar> {
  const [versions, holidays, leaves] = await Promise.all([
    supabase
      .from("site_policy_versions")
      .select("*")
      .eq("site_id", siteId)
      .order("effective_from", { ascending: false })
      .order("created_at", { ascending: false }),
    supabase.from("holidays").select("*").gte("day", from).lte("day", to),
    allRows<Leave>((a, b) =>
      supabase
        .from("leave_requests")
        .select("*")
        .eq("site_id", siteId)
        .eq("status", "approved")
        .lte("start_date", to)
        .gte("end_date", from)
        .order("id")
        .range(a, b),
    ),
  ]);
  return { versions: unwrap(versions), holidays: unwrap(holidays), leaves };
}

export const dayKey = (employeeId: string, date: string) => `${employeeId}|${date}`;
export function indexDays(rows: readonly DayRow[]): Map<string, DayRow> {
  return new Map(rows.map((r) => [dayKey(r.employeeId, r.date), r]));
}
/** One worker's summary for one date using the rules, holidays and leave in force on that date. */
export function summarize(
  employeeId: string,
  siteId: string,
  date: string,
  days: Map<string, DayRow>,
  cal: Calendar,
  now = dhakaNow(),
): DaySummary & { events: DayEvents; corrected: boolean } {
  const row = days.get(dayKey(employeeId, date));
  const rules = rulesForDate(cal.versions, date);
  const ctx = dayContext({
    date,
    employeeId,
    siteId,
    workingDays: rules.workingDays,
    holidays: cal.holidays,
    leaves: cal.leaves,
    today: now.date,
    nowMinutes: now.minutes,
    policy: rules.policy,
  });
  const events: DayEvents = row ? { mi: row.mi, mo: row.mo, ai: row.ai, fo: row.fo } : NO_EVENTS;
  return { ...summarizeDay(events, rules.policy, ctx), events, corrected: row?.corrected ?? false };
}

export function friendlyError(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  if (/duplicate key|already exists/i.test(msg)) return "That ID, code or name is already in use.";
  if (/row-level security|permission denied|not allowed/i.test(msg))
    return "You do not have permission to do that.";
  if (/failed to fetch|network/i.test(msg))
    return "No internet connection. Check your connection and try again.";
  return msg || "Something went wrong. Try again.";
}

export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y ?? 1970, m ?? 1, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
