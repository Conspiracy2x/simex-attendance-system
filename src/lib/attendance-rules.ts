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

export type ShiftType = "day" | "night";
export const SHIFT_LABELS = { day: "Day Shift", night: "Night Shift" } as const;

export const DEFAULT_NIGHT_SHIFT = {
  start: "20:00",
  breakStart: "00:00",
  breakEnd: "01:00",
  end: "04:00",
};
export type NightShiftSchedule = typeof DEFAULT_NIGHT_SHIFT;
// Old versions without a stored schedule retain their original interpretation.
export const LEGACY_NIGHT_SHIFT = { ...DEFAULT_NIGHT_SHIFT, end: "05:00" };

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
  nightShift?: NightShiftSchedule;
  dayBreakPaid?: boolean;
  nightBreakPaid?: boolean;
  /** Active break policy after selecting the worker's shift. */
  breakPaid?: boolean;
  normalRateOvertime?: boolean;
  workedBreakOvertime?: boolean;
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
  if (src["normalRateOvertime"] === true) out.normalRateOvertime = true;
  if (src["workedBreakOvertime"] === true) out.workedBreakOvertime = true;
  if (typeof src["dayBreakPaid"] === "boolean") out.dayBreakPaid = src["dayBreakPaid"];
  if (typeof src["nightBreakPaid"] === "boolean") out.nightBreakPaid = src["nightBreakPaid"];
  const night = src["nightShift"];
  if (night && typeof night === "object") {
    const values = night as Record<string, unknown>;
    const schedule = { ...(out.nightBreakPaid ? DEFAULT_NIGHT_SHIFT : LEGACY_NIGHT_SHIFT) };
    for (const key of Object.keys(schedule) as (keyof NightShiftSchedule)[]) {
      const value = values[key];
      if (typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value))
        schedule[key] = value;
    }
    out.nightShift = schedule;
  }
  return out;
}

export function toMinutes(clock: string): number {
  const [h, m] = clock.split(":");
  return Number(h ?? 0) * 60 + Number(m ?? 0);
}
/** A time of day as a 12-hour clock, e.g. "7:05 AM". Minutes are counted from midnight. */
export function formatClock(minutes: number | null): string {
  if (minutes === null) return "—";
  const m = ((Math.floor(minutes) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
export const formatShiftClock = (minutes: number | null) =>
  minutes !== null && minutes >= 1440 ? `${formatClock(minutes)} (next day)` : formatClock(minutes);
/** A stored "HH:MM" schedule time as a 12-hour clock. */
export function formatClockText(clock: string): string {
  return formatClock(toMinutes(clock));
}
/** Rewrites any 24-hour "HH:MM" inside a message as a 12-hour time. */
export function clockTo12Hour(text: string): string {
  return text.replace(/\b([01]\d|2[0-3]):([0-5]\d)(?!\s*[AP]M)\b/g, (m) => formatClockText(m));
}
export function formatDuration(minutes: number, compact = false): string {
  const total = Number.isFinite(minutes) ? Math.max(0, Math.round(minutes)) : 0;
  const hours = Math.floor(total / 60);
  const remainder = total % 60;
  if (compact) return hours ? `${hours}h${remainder ? ` ${remainder}m` : ""}` : `${remainder}m`;
  const parts = [];
  if (hours) parts.push(`${hours} ${hours === 1 ? "hour" : "hours"}`);
  if (remainder || !hours) parts.push(`${remainder} ${remainder === 1 ? "minute" : "minutes"}`);
  return parts.join(" ");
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
/** A calendar date such as "7 Dec 2026". */
export function formatDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
/** A recorded moment as a 12-hour Bangladesh time, optionally with its date. */
export function formatInstant(iso: string | null | undefined, withDate = false): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const d = dhakaNow(new Date(t));
  return withDate ? `${formatDate(d.date)}, ${formatClock(d.minutes)}` : formatClock(d.minutes);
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
  if (policy.breakPaid)
    return nowMinutes < toMinutes(policy.regularEnd) ? "morning_in" : "final_out";
  if (nowMinutes < toMinutes(policy.morningEnd)) return "morning_in";
  if (nowMinutes < toMinutes(policy.afternoonOpen)) return "morning_out";
  if (nowMinutes < toMinutes(policy.regularEnd)) return "afternoon_in";
  return "final_out";
}

/** When a check-in event opens; checkouts have no opening time. */
export function opensAt(event: EventType, policy: Policy): number | null {
  if (event === "morning_in") return toMinutes(policy.morningOpen);
  if (event === "afternoon_in") return toMinutes(policy.afternoonOpen);
  return null;
}

export interface SessionInfo {
  event: EventType;
  /** Set while the session's check-in has not opened yet. */
  opens: number | null;
  /** The site's working hours, e.g. "7:00 AM – 12:00 PM and 2:00 PM – 5:00 PM". */
  hours: string;
  /** What the rules mean right now (late marking, overtime). */
  note: string;
  next: { label: string; at: number; tomorrow: boolean };
}
/** The session in force now, the site's working hours and when the next session begins. */
export function sessionInfo(nowMinutes: number, policy: Policy): SessionInfo {
  const event = currentSession(nowMinutes, policy);
  const t = (k: (typeof TIME_KEYS)[number]) => toMinutes(policy[k]);
  const c = (k: (typeof TIME_KEYS)[number]) => formatClockText(policy[k]);
  const hours = policy.breakPaid
    ? `${c("morningStart")} – ${c("regularEnd")} · paid break ${c("morningEnd")} – ${c("afternoonStart")}`
    : `${c("morningStart")} – ${c("morningEnd")} and ${c("afternoonStart")} – ${c("regularEnd")}`;
  const lateFrom = (start: number) => formatClock(start + policy.graceMin);
  const opening = opensAt(event, policy);
  const opens = opening !== null && nowMinutes < opening ? opening : null;
  if (event === "morning_in")
    return {
      event,
      opens,
      hours,
      note:
        opens !== null
          ? `Check-in opens at ${c("morningOpen")}. Work starts at ${c("morningStart")}.`
          : `Arrivals after ${lateFrom(t("morningStart"))} are marked late automatically.`,
      next: policy.breakPaid
        ? { label: EVENT_LABELS.final_out, at: t("regularEnd"), tomorrow: false }
        : { label: EVENT_LABELS.morning_out, at: t("morningEnd"), tomorrow: false },
    };
  if (event === "morning_out")
    return {
      event,
      opens,
      hours,
      note: `Morning work ended at ${c("morningEnd")}. Only workers who are checked in are listed.`,
      next: { label: EVENT_LABELS.afternoon_in, at: t("afternoonOpen"), tomorrow: false },
    };
  if (event === "afternoon_in")
    return {
      event,
      opens,
      hours,
      note: `Arrivals after ${lateFrom(t("afternoonStart"))} are marked late automatically.`,
      next: { label: EVENT_LABELS.final_out, at: t("regularEnd"), tomorrow: false },
    };
  const threshold = t("overtimeThreshold");
  return nowMinutes <= threshold
    ? {
        event,
        opens,
        hours,
        note: `A checkout up to ${formatClock(threshold)} earns no overtime.`,
        next: { label: "Overtime eligibility", at: threshold + 1, tomorrow: false },
      }
    : {
        event,
        opens,
        hours,
        note: `Overtime is being counted for workers who are still checked in.`,
        next: { label: EVENT_LABELS.morning_in, at: t("morningOpen"), tomorrow: true },
      };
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

/** Why a worker cannot be recorded for an event; mirrors the server's wording. Null when they can. */
export function ineligibleReason(event: EventType, ev: DayEvents): string | null {
  if (eligibleFor(event, ev)) return null;
  const done = ev[EVENT_KEY[event]] !== null;
  if (done) return "Attendance already recorded";
  if (event === "morning_in") return "Already has attendance today";
  if (event === "morning_out")
    return ev.mi === null ? "Not checked in this morning" : "Already checked out";
  if (event === "afternoon_in") return "Already checked out for the day";
  return ev.fo !== null ? "Already checked out" : "Not currently checked in";
}

/** What the recorded time means under the site's rules, for instant feedback after a scan. */
export function punctuality(
  event: EventType,
  minutes: number,
  policy: Policy,
): { text: string; tone: "good" | "warn" } {
  const start = toMinutes(event === "morning_in" ? policy.morningStart : policy.afternoonStart);
  if (event === "morning_in" || event === "afternoon_in")
    return minutes > start + policy.graceMin
      ? { text: `Late by ${formatDuration(minutes - start)}`, tone: "warn" }
      : { text: "On time", tone: "good" };
  const end = toMinutes(event === "morning_out" ? policy.morningEnd : policy.regularEnd);
  if (minutes < end) return { text: `Left ${formatDuration(end - minutes)} early`, tone: "warn" };
  if (event === "final_out" && minutes > toMinutes(policy.overtimeThreshold))
    return { text: "Overtime eligible", tone: "good" };
  return { text: "On time", tone: "good" };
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

/** Overtime so far: from the final checkout once recorded, otherwise running while the worker is still in. */
export function liveOvertime(ev: DayEvents, nowMinutes: number, policy: Policy): number {
  if (policy.breakPaid) {
    const start = ev.ai ?? ev.mi;
    const end = ev.fo ?? (isCheckedIn(ev) ? nowMinutes : null);
    return start === null || end === null
      ? 0
      : Math.min(Math.max(0, end - start), overtimeMinutes(end, policy));
  }
  if (ev.fo !== null) return overtimeMinutes(ev.fo, policy);
  return isCheckedIn(ev) ? overtimeMinutes(nowMinutes, policy) : 0;
}
/**
 * Check-ins and checkouts already known to be missing during the running day. A final
 * checkout is never reported missing while the day is open: the worker may still be working.
 */
export function missingSoFar(ev: DayEvents, nowMinutes: number, policy: Policy): EventType[] {
  const { mi, mo, ai, fo } = ev;
  const out: EventType[] = [];
  if (policy.breakPaid && mo === null && ai === null)
    return mi === null && fo !== null ? ["morning_in"] : [];
  if (mi === null && mo !== null) out.push("morning_in");
  if (
    mi !== null &&
    mo === null &&
    (ai !== null || fo !== null || nowMinutes >= toMinutes(policy.afternoonStart))
  )
    out.push("morning_out");
  if (ai === null && fo !== null) out.push("afternoon_in");
  return out;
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
  additional?: number;
  overtime: number;
  overtimeEligible: boolean;
  breakMinutes: number | null;
  actualWorkMinutes?: number | null;
  regularPayableMinutes?: number;
  missing: EventType[];
  exceedsMax: boolean;
}

export function overlapMinutes(start: number, end: number, from: number, to: number) {
  return Math.max(0, Math.min(end, to) - Math.max(start, from));
}

/** Summarises one worker's day. Only recorded check-in/check-out pairs count as worked time; nothing is assumed. */
export function summarizeDay(ev: DayEvents, policy: Policy, ctx: DayContext): DaySummary {
  const { mi, mo, ai, fo } = ev;
  const morningDone = mi !== null && mo !== null;
  const afternoonDone = ai !== null && fo !== null;
  const morningTouched = mi !== null || mo !== null;
  const afternoonTouched =
    ai !== null || (fo !== null && (ai !== null || mo !== null || mi === null));
  const continuous =
    (policy.breakPaid || policy.workedBreakOvertime) &&
    mi !== null &&
    fo !== null &&
    mo === null &&
    ai === null;
  const paidGap =
    policy.breakPaid && morningDone && afternoonDone
      ? overlapMinutes(mo, ai, toMinutes(policy.morningEnd), toMinutes(policy.afternoonStart))
      : 0;
  const worked = continuous
    ? Math.max(0, fo - mi)
    : (morningDone ? Math.max(0, mo - mi) : 0) +
      (afternoonDone ? Math.max(0, fo - ai) : 0) +
      paidGap;
  const overtime = Math.min(
    worked,
    (policy.breakPaid && fo !== null ? liveOvertime(ev, fo, policy) : overtimeMinutes(fo, policy)) +
      (!policy.breakPaid && policy.workedBreakOvertime
        ? (continuous
            ? ([[mi, fo]] as const)
            : ([
                [mi, mo],
                [ai, fo],
              ] as const)
          ).reduce(
            (minutes, [start, end]) =>
              minutes +
              (start === null || end === null
                ? 0
                : Math.max(
                    0,
                    Math.min(end, toMinutes(policy.afternoonStart)) -
                      Math.max(start, toMinutes(policy.morningEnd)),
                  )),
            0,
          )
        : 0),
  );
  const missing: EventType[] = [];
  if (mi !== null && fo !== null && mo === null && ai === null) {
    if (!continuous) missing.push("morning_out", "afternoon_in");
  } else {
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
  } else if (continuous || (morningDone && afternoonDone)) status = "present";
  else if (ctx.closed !== "past") status = "in_progress";
  else if (missing.length === 0 && (morningDone || afternoonDone)) status = "half_day";
  else status = "incomplete";
  let early = 0;
  if (fo !== null) early += Math.max(0, toMinutes(policy.regularEnd) - fo);
  else if (mo !== null && ai === null) early += Math.max(0, toMinutes(policy.morningEnd) - mo);
  const scheduledRegular =
    policy.breakPaid || toMinutes(policy.regularEnd) >= 1440
      ? (continuous
          ? ([[mi, fo]] as const)
          : ([
              [mi, mo],
              [ai, fo],
            ] as const)
        ).reduce((minutes, [start, end]) => {
          if (start === null || end === null) return minutes;
          if (policy.breakPaid)
            return (
              minutes +
              overlapMinutes(
                start,
                end,
                toMinutes(policy.morningStart),
                toMinutes(policy.regularEnd),
              )
            );
          return (
            minutes +
            Math.max(
              0,
              Math.min(end, toMinutes(policy.morningEnd)) -
                Math.max(start, toMinutes(policy.morningStart)),
            ) +
            Math.max(
              0,
              Math.min(end, toMinutes(policy.regularEnd)) -
                Math.max(start, toMinutes(policy.afternoonStart)),
            )
          );
        }, paidGap)
      : null;
  return {
    status,
    lateMorning:
      mi === null ? 0 : Math.max(0, mi - toMinutes(policy.morningStart) - policy.graceMin),
    lateAfternoon:
      ai === null ? 0 : Math.max(0, ai - toMinutes(policy.afternoonStart) - policy.graceMin),
    earlyDeparture: early,
    worked,
    regular: scheduledRegular ?? Math.max(0, worked - overtime),
    ...(scheduledRegular !== null
      ? { additional: Math.max(0, worked - scheduledRegular - overtime) }
      : {}),
    overtime,
    overtimeEligible: overtime > 0,
    breakMinutes: continuous
      ? policy.breakPaid
        ? null
        : 0
      : mo !== null && ai !== null
        ? Math.max(0, ai - mo)
        : null,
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
  const matching = versions.find((version) => version.effective_from <= date);
  const hit = matching ?? versions[versions.length - 1];
  if (!hit) return { policy: DEFAULT_POLICY, workingDays: DEFAULT_WORKING_DAYS };
  const policy = resolvePolicy(hit.policy);
  if (!matching) {
    if (policy.nightBreakPaid) delete policy.nightShift;
    delete policy.dayBreakPaid;
    delete policy.nightBreakPaid;
  }
  return { policy, workingDays: hit.working_days };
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
