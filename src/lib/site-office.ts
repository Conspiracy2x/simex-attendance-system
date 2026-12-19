import {
  employeeShiftPolicy,
  fixedPayMinutes,
  fixedPayPunches,
  workPolicyOn,
  type WorkPolicyVersion,
} from "./employee-work-policy";
import { withPayroll } from "@/integrations/supabase/payroll-database";
// Reads and small helpers for the Site Office. Every read goes through the signed-in
// person's own access, so the database decides which sites and workers come back.
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { nextWorkDate, resolveShiftTimeline, shiftClosingMinute } from "./site-shifts";
import { fetchReviewedDays, workbookShiftSpan, type ReviewedDay } from "./reviewed-attendance";
import type { QueryClient } from "@tanstack/react-query";

import {
  NO_EVENTS,
  clockTo12Hour,
  dayContext,
  dhakaNow,
  minutesOnDate,
  rulesForDate,
  summarizeDay,
  type Policy,
  type DayEvents,
  type DaySummary,
} from "./attendance-rules";

export type Site = Tables<"sites"> & { department?: "head_office" | "site_office" | "factory" };
export type Employee = Tables<"employees">;
export type Team = Tables<"teams">;
export type Holiday = Tables<"holidays">;
export type Leave = Tables<"leave_requests">;
export type Correction = Tables<"attendance_corrections">;
export type Batch = Tables<"attendance_batches">;
export type PolicyVersion = Tables<"site_policy_versions">;
export type OvertimeDecision = Tables<"overtime_approvals"> & { reason?: string | null };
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
  timeline: (employeeId: string, date: string) =>
    ["site-office", "timeline", employeeId, date] as const,
  overtime: (siteId: string, from: string, to: string) =>
    ["site-office", "overtime", siteId, from, to] as const,
};

/** Lists that change rarely (workers, teams, rules) are reused for this long before being read again. */
export const SLOW_STALE_MS = 5 * 60 * 1000;
const LIVE_KEYS = new Set(["days", "batches", "dashboard", "timeline", "overtime"]);
/** After attendance is recorded only the attendance lists are read again, not workers or teams. */
export function refreshAttendance(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({
    predicate: (q) =>
      q.queryKey[0] === "site-office" &&
      typeof q.queryKey[1] === "string" &&
      LIVE_KEYS.has(q.queryKey[1]),
  });
}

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
export const fetchTeams = (siteId: string): Promise<Team[]> =>
  allRows((from, to) =>
    supabase
      .from("teams")
      .select("*")
      .eq("site_id", siteId)
      .order("name")
      .order("id")
      .range(from, to),
  );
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

export interface TimelineEntry {
  id: string;
  event: string;
  recordedAt: string;
  recordedBy: string;
  status: string;
  mode: string;
  teamId: string | null;
  gpsVerified: boolean;
  distanceM: number | null;
  exceptionStatus: string | null;
  exceptionReason: string | null;
  photos: { id: string; path: string; removed: boolean }[];
}
export interface Timeline {
  entries: TimelineEntry[];
  corrections: Correction[];
  /** Short-lived viewing links by storage path. */
  links: Record<string, string>;
}
/** Everything recorded for one worker on one date: each event, who recorded it and the shared photographs. */
export async function fetchTimeline(employeeId: string, date: string): Promise<Timeline> {
  const [records, corrections] = await Promise.all([
    supabase
      .from("attendance_records")
      .select("id,batch_id,event,recorded_at,recorded_by,status")
      .eq("employee_id", employeeId)
      .eq("work_date", date)
      .order("recorded_at"),
    supabase
      .from("attendance_corrections")
      .select("*")
      .eq("employee_id", employeeId)
      .eq("work_date", date)
      .order("requested_at"),
  ]);
  const rows = unwrap(records);
  const batchIds = [...new Set(rows.map((r) => r.batch_id))];
  const [batches, photos] =
    batchIds.length === 0
      ? [[], []]
      : await Promise.all([
          supabase
            .from("attendance_batches")
            .select("id,mode,team_id,gps_verified,distance_m,exception_status,exception_reason")
            .in("id", batchIds)
            .then(unwrap),
          supabase
            .from("attendance_photos")
            .select("id,batch_id,storage_path,deleted_at")
            .in("batch_id", batchIds)
            .order("created_at")
            .then(unwrap),
        ]);
  const live = photos.filter((p) => !p.deleted_at).map((p) => p.storage_path);
  const links: Record<string, string> = {};
  if (live.length > 0) {
    const { data } = await supabase.storage.from("attendance-photos").createSignedUrls(live, 300);
    for (const l of data ?? []) if (l.path && l.signedUrl) links[l.path] = l.signedUrl;
  }
  return {
    corrections: unwrap(corrections),
    links,
    entries: rows.map((r) => {
      const b = batches.find((x) => x.id === r.batch_id);
      return {
        id: r.id,
        event: r.event,
        recordedAt: r.recorded_at,
        recordedBy: r.recorded_by,
        status: r.status,
        mode: b?.mode ?? "team",
        teamId: b?.team_id ?? null,
        gpsVerified: b?.gps_verified ?? false,
        distanceM: b?.distance_m ?? null,
        exceptionStatus: b?.exception_status ?? null,
        exceptionReason: b?.exception_reason ?? null,
        photos: photos
          .filter((p) => p.batch_id === r.batch_id)
          .map((p) => ({ id: p.id, path: p.storage_path, removed: p.deleted_at !== null })),
      };
    }),
  };
}

export interface DayRow extends DayEvents {
  shiftType?: "day" | "night";
  employeeId: string;
  date: string;
  corrected: boolean;
  reviewed?: ReviewedDay;
  attendanceEmployee?: ReviewedDay["attendanceEmployee"];
}
export type AttendancePerson = Pick<
  Employee,
  "id" | "employee_code" | "full_name" | "designation" | "team_id" | "status"
> & {
  staff_type?: string | null;
  recordedOnly?: boolean;
};

/** A transferred employee stays visible on their recorded days at this site. */
export function attendancePeople(
  roster: readonly AttendancePerson[],
  days: Iterable<DayRow>,
): AttendancePerson[] {
  const people = new Map(roster.map((employee) => [employee.id, employee]));
  for (const { employeeId, reviewed, attendanceEmployee } of days) {
    const identity = reviewed?.attendanceEmployee ?? attendanceEmployee;
    if (!identity || people.has(employeeId)) continue;
    people.set(employeeId, {
      id: employeeId,
      employee_code: identity.code,
      full_name: identity.name,
      designation: identity.designation ?? "",
      staff_type: identity.staffType ?? null,
      team_id: null,
      status: "inactive",
      recordedOnly: true,
    });
  }
  return [...people.values()];
}

/** Each worker's four recorded times per day, with approved corrections already applied by the server. */
export async function fetchDays(
  from: string,
  to: string,
  siteId: string,
  employeeId?: string,
): Promise<DayRow[]> {
  const [live, reviewed] = await Promise.all([
    supabase.rpc(
      "attendance_days",
      employeeId
        ? { _from: from, _to: to, _site_id: siteId, _employee_id: employeeId }
        : { _from: from, _to: to, _site_id: siteId },
    ),
    fetchReviewedDays(siteId, from, to, employeeId),
  ]);
  const raw = unwrap(live);
  const out: DayRow[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!Array.isArray(r) || typeof r[0] !== "string" || typeof r[1] !== "string") continue;
    const date = r[1];
    const m = (v: unknown) => (typeof v === "number" ? minutesOnDate(v, date) : null);
    const identity = r[7];
    out.push({
      employeeId: r[0],
      date,
      mi: m(r[2]),
      mo: m(r[3]),
      ai: m(r[4]),
      fo: m(r[5]),
      corrected: r[6] === true,
      shiftType: r[8] === "night" ? "night" : "day",
      ...(identity &&
      typeof identity === "object" &&
      !Array.isArray(identity) &&
      typeof identity["code"] === "string" &&
      typeof identity["name"] === "string"
        ? {
            attendanceEmployee: {
              code: identity["code"],
              name: identity["name"],
              staffType: typeof identity["staffType"] === "string" ? identity["staffType"] : null,
              designation:
                typeof identity["designation"] === "string" ? identity["designation"] : "",
            },
          }
        : {}),
    });
  }
  const liveKeys = new Set(out.map((row) => dayKey(row.employeeId, row.date)));
  for (const row of reviewed) {
    if (!liveKeys.has(dayKey(row.employeeId, row.date)))
      out.push({
        ...NO_EVENTS,
        ...row.punches,
        employeeId: row.employeeId,
        date: row.date,
        corrected: false,
        reviewed: row,
        ...(row.shiftType ? { shiftType: row.shiftType } : {}),
      });
  }
  return out;
}

export interface Calendar {
  versions: PolicyVersion[];
  holidays: Holiday[];
  leaves: Leave[];
  overtimeDecisions?: ReadonlyMap<string, OvertimeDecision>;
  workPolicies?: ReadonlyMap<string, readonly WorkPolicyVersion[]>;
}
export async function fetchCalendar(siteId: string, from: string, to: string): Promise<Calendar> {
  const [versions, holidays, leaves, special, overtime] = await Promise.all([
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
    withPayroll(supabase).rpc("site_employee_work_policies", {
      p_site: siteId,
      p_from: from,
      p_to: to,
    }),
    fetchOvertimeDecisions(siteId, from, to),
  ]);
  const workPolicies = new Map<string, WorkPolicyVersion[]>();
  for (const version of special.error?.code === "PGRST202"
    ? []
    : (unwrap(special) as unknown as WorkPolicyVersion[])) {
    const entries = workPolicies.get(version.employeeId) ?? [];
    entries.push(version);
    workPolicies.set(version.employeeId, entries);
  }
  return {
    versions: unwrap(versions),
    holidays: unwrap(holidays),
    leaves,
    workPolicies,
    overtimeDecisions: new Map(
      overtime.map((decision) => [dayKey(decision.employee_id, decision.work_date), decision]),
    ),
  };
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
): DaySummary & {
  events: DayEvents;
  corrected: boolean;
  source?: "manual" | "excel" | "automated" | "corrected" | "head_office" | "head_office_excel";
  remarks?: string;
  shiftType?: "day" | "night";
  shiftNowMinutes?: number;
  additional?: number;
  overtimeStart?: number | null;
  overtimeEnd?: number | null;
  manualOvertime?: boolean;
  recordedHours?: boolean;
  effectivePolicy?: Policy;
  overtimeLimit?: number;
} {
  const row = days.get(dayKey(employeeId, date));
  const rules = rulesForDate(cal.versions, date);
  const shift = row?.shiftType ?? row?.reviewed?.shiftType ?? "day";
  const work = workPolicyOn(cal.workPolicies, employeeId, date);
  const policy = employeeShiftPolicy(rules.policy, shift, work);
  const yesterdayNight =
    shift === "night" &&
    date === nextWorkDate(now.date, -1) &&
    now.minutes + 1440 < shiftClosingMinute(policy);
  const ctx = dayContext({
    date,
    employeeId,
    siteId,
    workingDays: rules.workingDays,
    holidays: cal.holidays,
    leaves: cal.leaves,
    today: yesterdayNight ? date : now.date,
    nowMinutes: yesterdayNight ? now.minutes + 1440 : now.minutes,
    policy,
  });
  const clockEvents: DayEvents = row
    ? { mi: row.mi, mo: row.mo, ai: row.ai, fo: row.fo }
    : NO_EVENTS;
  const events = row?.reviewed ? resolveShiftTimeline(clockEvents, shift) : clockEvents;
  const fixedPay = work?.method === "fixed_pay";
  const computed = summarizeDay(
    events,
    fixedPay ? { ...policy, workedBreakOvertime: true } : policy,
    ctx,
  );
  const manualOvertime = fixedPay || work?.overtime === "manual";
  if (fixedPay) {
    const reviewed = row?.reviewed;
    const status =
      reviewed?.status ??
      (computed.status === "absent"
        ? "pending"
        : fixedPay && computed.status === "half_day" && ctx.leave !== "half"
          ? "present"
          : computed.status);
    const rawPunches = reviewed?.punches ?? (reviewed ? NO_EVENTS : clockEvents);
    const clock = (minute: number | null) => (minute === null ? null : minute % 1440);
    const actual = fixedPayPunches(
      {
        mi: clock(rawPunches.mi),
        mo: clock(rawPunches.mo),
        ai: clock(rawPunches.ai),
        fo: clock(rawPunches.fo),
      },
      reviewed?.punches?.breakMinutes ?? reviewed?.breakMinutes,
    );
    const payable = fixedPayMinutes(status);
    const duration = actual.invalid ? null : actual.minutes;
    const decision = cal.overtimeDecisions?.get(dayKey(employeeId, date));
    const limit = reviewed ? reviewed.overtimeMinutes : (duration ?? 0);
    const overtime =
      decision?.status === "approved" && decision.reason && decision.minutes <= limit
        ? decision.minutes
        : 0;
    return {
      ...computed,
      status,
      worked: duration ?? 0,
      actualWorkMinutes: duration ?? (payable ? null : computed.worked),
      regular: duration === null ? 0 : Math.max(0, duration - overtime),
      regularPayableMinutes: payable,
      additional: 0,
      overtime,
      overtimeEligible: overtime > 0,
      manualOvertime: true,
      overtimeLimit: limit,
      exceedsMax: false,
      missing: reviewed ? [] : computed.missing,
      breakMinutes: reviewed
        ? (reviewed.breakMinutes ?? reviewed.punches?.breakMinutes ?? null)
        : computed.breakMinutes,
      events,
      effectivePolicy: policy,
      corrected: row?.corrected ?? false,
      ...(reviewed?.shiftType || row?.shiftType ? { shiftType: shift } : {}),
      ...(yesterdayNight ? { shiftNowMinutes: now.minutes + 1440 } : {}),
      ...(reviewed?.remarks ? { remarks: reviewed.remarks } : {}),
      ...(row ? { source: reviewed?.source ?? (row.corrected ? "corrected" : "automated") } : {}),
    };
  }
  const timeBasedLimit = work?.method === "recorded" ? computed.worked : computed.overtime;
  const approval = cal.overtimeDecisions?.get(dayKey(employeeId, date));
  const manualApproved =
    manualOvertime && approval?.status === "approved" && approval.reason
      ? Math.min(computed.worked, timeBasedLimit, approval.minutes)
      : 0;
  const calculation =
    work?.method === "recorded"
      ? {
          ...computed,
          regular: computed.worked - manualApproved,
          additional: 0,
          overtime: manualApproved,
          overtimeEligible: manualApproved > 0,
        }
      : manualOvertime
        ? { ...computed, overtime: manualApproved, overtimeEligible: manualApproved > 0 }
        : computed;
  const result =
    calculation.status === "absent" ? { ...calculation, status: "pending" as const } : calculation;
  const reviewed = row?.reviewed;
  if (reviewed) {
    const workbookPunches = reviewed.punches?.workbookValidated ? reviewed.punches : null;
    const workbookSpan = workbookPunches ? workbookShiftSpan(workbookPunches) : null;
    const amounts =
      !reviewed.punches || "oi" in reviewed.punches || reviewed.punches.workbookValidated
        ? {
            worked: reviewed.regularMinutes + reviewed.additionalMinutes + reviewed.overtimeMinutes,
            regular: reviewed.regularMinutes,
            additional: reviewed.additionalMinutes,
            exceedsMax:
              reviewed.regularMinutes + reviewed.additionalMinutes + reviewed.overtimeMinutes >
              policy.maxDailyMinutes,
            overtimeStart: reviewed.punches?.oi ?? null,
            overtimeEnd: reviewed.punches?.oo ?? null,
            overtime: reviewed.overtimeMinutes,
            overtimeEligible: reviewed.overtimeMinutes > 0,
            status: reviewed.status,
          }
        : reviewed.status === "half_day"
          ? { status: "half_day" as const }
          : {};
    return {
      ...result,
      ...amounts,
      ...(manualOvertime
        ? {
            manualOvertime,
            overtimeLimit:
              reviewed.overtimeMinutes || (work?.method === "recorded" ? 0 : timeBasedLimit),
          }
        : {}),
      ...(reviewed.shiftType ? { shiftType: reviewed.shiftType } : {}),
      ...(reviewed.shiftType
        ? { breakMinutes: reviewed.breakMinutes ?? null }
        : workbookSpan
          ? { breakMinutes: Math.max(workbookSpan.gap, workbookPunches?.breakMinutes ?? 0) }
          : {}),
      ...(reviewed.office
        ? {
            lateMorning: reviewed.office.lateMinutes,
            earlyDeparture: reviewed.office.earlyMinutes,
            breakMinutes: reviewed.office.breakMinutes,
            status:
              reviewed.status === "present" && reviewed.office.checkout === null
                ? ("in_progress" as const)
                : reviewed.status,
          }
        : {}),
      events: reviewed.office
        ? { ...events, mi: reviewed.office.checkIn, fo: reviewed.office.checkout }
        : events,
      corrected: false,
      source: reviewed.source ?? "excel",
      ...(reviewed.remarks ? { remarks: reviewed.remarks } : {}),
    };
  }
  return {
    ...result,
    events,
    ...(work ? { effectivePolicy: policy, recordedHours: work.method === "recorded" } : {}),
    ...(manualOvertime ? { manualOvertime, overtimeLimit: timeBasedLimit } : {}),
    ...(row ? { shiftType: shift } : {}),
    ...(yesterdayNight ? { shiftNowMinutes: now.minutes + 1440 } : {}),
    corrected: row?.corrected ?? false,
    ...(row ? { source: row.corrected ? ("corrected" as const) : ("automated" as const) } : {}),
  };
}

export function friendlyError(error: unknown): string {
  const msg =
    error && typeof error === "object" && "message" in error
      ? String(error.message)
      : String(error ?? "");
  if (/duplicate key/i.test(msg)) return "That ID, code or name is already in use.";
  if (/row-level security|permission denied|not allowed/i.test(msg))
    return "You do not have permission to do that.";
  if (/failed to fetch|network/i.test(msg))
    return "No internet connection. Check your connection and try again.";
  if (/schema cache|relation .* does not exist|function .* does not exist/i.test(msg))
    return "This action is unavailable right now. Ask your administrator to check the system setup.";
  if (/violates .* constraint|invalid input syntax|unexpected token/i.test(msg))
    return "Some values could not be accepted. Check the form and try again.";
  return msg ? clockTo12Hour(msg) : "Something went wrong. Try again.";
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
