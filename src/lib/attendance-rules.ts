// Pure attendance rules: schedule, lateness, working time and overtime. The database
// applies the same eligibility rules when attendance is submitted; these drive the
// screens and reports. All clock values are minutes from the start of the work date
// in Asia/Dhaka (UTC+6, no daylight saving).
export type EventType = "morning_in" | "morning_out" | "afternoon_in" | "final_out";
export const EVENTS: readonly EventType[] = [
  "morning_in",
  "morning_out",
  "afternoon_in",
  "final_out",
];
export const EVENT_LABELS: Record<EventType, string> = {
  morning_in: "Morning check-in",
  morning_out: "Morning check-out",
  afternoon_in: "Afternoon check-in",
  final_out: "Final check-out",
};

export type OvertimeMethod = "after_threshold" | "from_regular_end";
export interface Policy {
  morningOpen: string;
  morningStart: string;
  morningEnd: string;
  afternoonOpen: string;
  afternoonStart: string;
  regularEnd: string;
  overtimeThreshold: string;
  overtimeMethod: OvertimeMethod;
  graceMin: number;
  maxDailyMinutes: number;
  photoWindowMin: number;
  teamMaxSize: number;
}
export const DEFAULT_POLICY: Policy = {
  morningOpen: "06:30",
  morningStart: "07:00",
  morningEnd: "12:00",
  afternoonOpen: "13:30",
  afternoonStart: "14:00",
  regularEnd: "17:00",
  overtimeThreshold: "17:30",
  overtimeMethod: "after_threshold",
  graceMin: 0,
  maxDailyMinutes: 720,
  photoWindowMin: 15,
  teamMaxSize: 20,
};
export const DEFAULT_WORKING_DAYS: readonly number[] = [0, 1, 2, 3, 4, 6];
const TIME_KEYS = [
  "morningOpen",
  "morningStart",
  "morningEnd",
  "afternoonOpen",
  "afternoonStart",
  "regularEnd",
  "overtimeThreshold",
] as const;
const NUMBER_KEYS = ["graceMin", "maxDailyMinutes", "photoWindowMin", "teamMaxSize"] as const;

/** Fills a stored (possibly partial) policy with the default schedule. */
export function resolvePolicy(raw: unknown): Policy {
  const out: Policy = { ...DEFAULT_POLICY };
  if (typeof raw !== "object" || raw === null) return out;
  const src = raw as Record<string, unknown>;
  for (const k of TIME_KEYS) {
    const v = src[k];
    if (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)) out[k] = v;
  }
  for (const k of NUMBER_KEYS) {
    const v = src[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[k] = Math.round(v);
  }
  if (src["overtimeMethod"] === "from_regular_end" || src["overtimeMethod"] === "after_threshold")
    out.overtimeMethod = src["overtimeMethod"];
  return out;
}

export function toMinutes(clock: string): number {
  const [h, m] = clock.split(":");
  return Number(h ?? 0) * 60 + Number(m ?? 0);
}
export function formatClock(minutes: number | null): string {
  if (minutes === null) return "—";
  const m = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}
export function formatDuration(minutes: number): string {
  if (minutes <= 0) return "0m";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`;
}

const DHAKA_OFFSET_MS = 6 * 3600 * 1000;
/** Today's date, minutes since midnight and weekday (0 = Sunday) in Asia/Dhaka. */
export function dhakaNow(now: Date = new Date()): {
  date: string;
  minutes: number;
  weekday: number;
} {
  const d = new Date(now.getTime() + DHAKA_OFFSET_MS);
  return {
    date: d.toISOString().slice(0, 10),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
    weekday: d.getUTCDay(),
  };
}
/** Minutes from the start of `date` (Dhaka) to a recorded moment given in epoch seconds. */
export function minutesOnDate(epochSeconds: number, date: string): number {
  return Math.floor(
    (epochSeconds * 1000 + DHAKA_OFFSET_MS - Date.parse(`${date}T00:00:00Z`)) / 60000,
  );
}
/** The instant (ISO) of a Dhaka clock time on a date. */
export function dhakaInstant(date: string, clock: string): string {
  return new Date(Date.parse(`${date}T${clock}:00Z`) - DHAKA_OFFSET_MS).toISOString();
}
export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}
export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

export interface DayEvents {
  mi: number | null;
  mo: number | null;
  ai: number | null;
  fo: number | null;
}
export const NO_EVENTS: DayEvents = { mi: null, mo: null, ai: null, fo: null };

/** Which session a manager is most likely recording at this time of day. */
export function currentSession(nowMinutes: number, policy: Policy): EventType {
  if (nowMinutes < toMinutes(policy.morningEnd)) return "morning_in";
  if (nowMinutes < toMinutes(policy.afternoonOpen)) return "morning_out";
  if (nowMinutes < toMinutes(policy.regularEnd)) return "afternoon_in";
  return "final_out";
}

export function isCheckedIn(ev: DayEvents): boolean {
  return ev.fo === null && (ev.ai !== null || (ev.mi !== null && ev.mo === null));
}
export function isOnBreak(ev: DayEvents): boolean {
  return ev.mo !== null && ev.ai === null && ev.fo === null;
}
/** Whether a worker can be recorded for an event now. Checkouts only list workers who are in. */
export function eligibleFor(event: EventType, ev: DayEvents): boolean {
  const mi = ev.mi !== null;
  const mo = ev.mo !== null;
  const ai = ev.ai !== null;
  const fo = ev.fo !== null;
  if (event === "morning_in") return !(mi || mo || ai || fo);
  if (event === "morning_out") return mi && !mo && !ai && !fo;
  if (event === "afternoon_in") return !ai && !fo;
  return !fo && (ai || (mi && !mo));
}

/** Policy overtime: none up to the threshold; after it, counted by the chosen method. */
export function overtimeMinutes(finalOut: number | null, policy: Policy): number {
  if (finalOut === null || finalOut <= toMinutes(policy.overtimeThreshold)) return 0;
  const from =
    policy.overtimeMethod === "from_regular_end"
      ? toMinutes(policy.regularEnd)
      : toMinutes(policy.overtimeThreshold);
  return finalOut - from;
}

export type DayStatus =
  | "present"
  | "half_day"
  | "incomplete"
  | "in_progress"
  | "absent"
  | "pending"
  | "leave"
  | "holiday"
  | "rest_day";
export const STATUS_TEXT: Record<DayStatus, string> = {
  present: "Present",
  half_day: "Half day",
  incomplete: "Incomplete",
  in_progress: "In progress",
  absent: "Absent",
  pending: "Not recorded yet",
  leave: "On leave",
  holiday: "Holiday",
  rest_day: "Rest day",
};
export const STATUS_CODE: Record<DayStatus, string> = {
  present: "P",
  half_day: "H",
  incomplete: "I",
  in_progress: "…",
  absent: "A",
  pending: "",
  leave: "L",
  holiday: "HD",
  rest_day: "R",
};
export interface DayContext {
  workingDay: boolean;
  holiday: boolean;
  leave: "full" | "half" | null;
  /** past: the date is over; after_hours: today, regular hours finished; open: today, still running. */
  closed: "past" | "after_hours" | "open";
}
export interface DaySummary {
  status: DayStatus;
  lateMorning: number;
  lateAfternoon: number;
  earlyDeparture: number;
  worked: number;
  regular: number;
  overtime: number;
  overtimeEligible: boolean;
  breakMinutes: number | null;
  missing: EventType[];
  exceedsMax: boolean;
}

/** Summarises one worker's day. Only recorded check-in/check-out pairs count as worked time; nothing is assumed. */
export function summarizeDay(ev: DayEvents, policy: Policy, ctx: DayContext): DaySummary {
  const { mi, mo, ai, fo } = ev;
  const morningDone = mi !== null && mo !== null;
  const afternoonDone = ai !== null && fo !== null;
  const morningTouched = mi !== null || mo !== null;
  const afternoonTouched =
    ai !== null || (fo !== null && (ai !== null || mo !== null || mi === null));
  const worked =
    (morningDone ? Math.max(0, mo - mi) : 0) + (afternoonDone ? Math.max(0, fo - ai) : 0);
  const overtime = overtimeMinutes(fo, policy);
  const missing: EventType[] = [];
  if (mi !== null && fo !== null && mo === null && ai === null)
    missing.push("morning_out", "afternoon_in");
  else {
    if (morningTouched && mi === null) missing.push("morning_in");
    if (morningTouched && mo === null) missing.push("morning_out");
    if (afternoonTouched && ai === null) missing.push("afternoon_in");
    if (afternoonTouched && fo === null) missing.push("final_out");
  }
  let status: DayStatus;
  if (mi === null && mo === null && ai === null && fo === null) {
    if (ctx.leave === "full") status = "leave";
    else if (ctx.holiday) status = "holiday";
    else if (!ctx.workingDay) status = "rest_day";
    else status = ctx.closed === "open" ? "pending" : "absent";
  } else if (morningDone && afternoonDone) status = "present";
  else if (ctx.closed !== "past") status = "in_progress";
  else if (missing.length === 0 && (morningDone || afternoonDone)) status = "half_day";
  else status = "incomplete";
  let early = 0;
  if (fo !== null) early += Math.max(0, toMinutes(policy.regularEnd) - fo);
  else if (mo !== null && ai === null) early += Math.max(0, toMinutes(policy.morningEnd) - mo);
  return {
    status,
    lateMorning:
      mi === null ? 0 : Math.max(0, mi - toMinutes(policy.morningStart) - policy.graceMin),
    lateAfternoon:
      ai === null ? 0 : Math.max(0, ai - toMinutes(policy.afternoonStart) - policy.graceMin),
    earlyDeparture: early,
    worked,
    regular: Math.max(0, worked - overtime),
    overtime,
    overtimeEligible: overtime > 0,
    breakMinutes: mo !== null && ai !== null ? Math.max(0, ai - mo) : null,
    missing: ctx.closed === "past" ? missing : [],
    exceedsMax: worked > policy.maxDailyMinutes,
  };
}

export interface PolicyVersionLike {
  policy: unknown;
  working_days: number[];
  effective_from: string;
}
/** The rules that applied on a date: the newest version that started on or before it. Versions arrive newest first. */
export function rulesForDate(
  versions: readonly PolicyVersionLike[],
  date: string,
): { policy: Policy; workingDays: readonly number[] } {
  const hit = versions.find((v) => v.effective_from <= date) ?? versions[versions.length - 1];
  return hit
    ? { policy: resolvePolicy(hit.policy), workingDays: hit.working_days }
    : { policy: DEFAULT_POLICY, workingDays: DEFAULT_WORKING_DAYS };
}

export interface HolidayLike {
  site_id: string | null;
  day: string;
  kind: string;
}
export interface LeaveLike {
  employee_id: string;
  start_date: string;
  end_date: string;
  half_day: boolean;
  status: string;
}
/** Working day, holiday and approved-leave facts for one worker on one date. */
export function dayContext(args: {
  date: string;
  employeeId: string;
  siteId: string;
  workingDays: readonly number[];
  holidays: readonly HolidayLike[];
  leaves: readonly LeaveLike[];
  today: string;
  nowMinutes: number;
  policy: Policy;
}): DayContext {
  const marks = args.holidays.filter(
    (h) => h.day === args.date && (h.site_id === null || h.site_id === args.siteId),
  );
  const forcedWork = marks.some((h) => h.kind === "working_day");
  const holiday = !forcedWork && marks.some((h) => h.kind === "holiday");
  const leave = args.leaves.find(
    (l) =>
      l.status === "approved" &&
      l.employee_id === args.employeeId &&
      l.start_date <= args.date &&
      l.end_date >= args.date,
  );
  return {
    workingDay: forcedWork || (!holiday && args.workingDays.includes(weekdayOf(args.date))),
    holiday,
    leave: leave ? (leave.half_day ? "half" : "full") : null,
    closed:
      args.date < args.today
        ? "past"
        : args.nowMinutes >= toMinutes(args.policy.regularEnd)
          ? "after_hours"
          : "open",
  };
}

export const EVENT_KEY: Record<EventType, keyof DayEvents> = {
  morning_in: "mi",
  morning_out: "mo",
  afternoon_in: "ai",
  final_out: "fo",
};
