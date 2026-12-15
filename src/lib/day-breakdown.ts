// One worker's day as the dashboard and the Daily attendance page show it. Pure, so the
// numbers on the dashboard and the lists behind them always agree.
import {
  EVENT_KEY,
  currentSession,
  eligibleFor,
  isCheckedIn,
  isOnBreak,
  liveOvertime,
  missingSoFar,
  type DayEvents,
  type DaySummary,
  type EventType,
  type Policy,
} from "./attendance-rules";

import { shiftPolicy } from "./site-shifts";

export const DAY_FILTERS = {
  all: "Everyone",
  present: "Present",
  absent: "Absent",
  late: "Late",
  pending: "Not recorded yet",
  waiting: "Waiting for this session",
  working: "Working now",
  break: "On break",
  overtime: "Overtime",
  early: "Left early",
  missing: "Missing check-in or checkout",
  leave: "On leave",
} as const;
export type DayFilter = keyof typeof DAY_FILTERS;
export const isDayFilter = (v: unknown): v is DayFilter =>
  typeof v === "string" && Object.hasOwn(DAY_FILTERS, v);

export interface DayFacts {
  present: boolean;
  late: number;
  working: boolean;
  onBreak: boolean;
  /** Overtime minutes, still running for a worker who has not checked out. */
  overtime: number;
  overtimeRunning: boolean;
  missing: EventType[];
  /** Still to be recorded for the session in force now (today only). */
  waiting: boolean;
}
export type Summary = DaySummary & {
  events: DayEvents;
  shiftType?: "day" | "night";
  shiftNowMinutes?: number;
  manualOvertime?: boolean;
  recordedHours?: boolean;
  effectivePolicy?: Policy;
  source?: "manual" | "excel" | "automated" | "corrected" | "head_office" | "head_office_excel";
};

/** Live facts about a worker's day. `nowMinutes` is null for a date that is already over. */
export function dayFacts(s: Summary, basePolicy: Policy, clockMinutes: number | null): DayFacts {
  const policy = s.effectivePolicy ?? shiftPolicy(basePolicy, s.shiftType ?? "day");
  const nowMinutes = s.shiftNowMinutes ?? clockMinutes;
  const today = nowMinutes !== null;
  const ev = s.events;
  const reviewed = s.source === "excel" || s.source === "manual";
  const live = s.source === "automated" || s.source === "corrected";
  const session = today && live ? currentSession(nowMinutes, policy) : null;
  const inferOvertime = !s.manualOvertime && !s.recordedHours;
  const off = s.status === "leave" || s.status === "holiday" || s.status === "rest_day";
  return {
    present:
      ev.mi !== null ||
      ev.ai !== null ||
      ((s.source === "excel" || s.source === "manual") &&
        (s.status === "present" || s.status === "half_day")),
    late: s.lateMorning + s.lateAfternoon,
    working: today && isCheckedIn(ev),
    onBreak: today && isOnBreak(ev),
    overtime:
      inferOvertime && today && ev.fo === null && s.source !== "manual" && s.source !== "excel"
        ? liveOvertime(ev, nowMinutes, policy)
        : s.overtime,
    overtimeRunning:
      inferOvertime && today && ev.fo === null && liveOvertime(ev, nowMinutes, policy) > 0,
    missing: reviewed || !s.source ? [] : today ? missingSoFar(ev, nowMinutes, policy) : s.missing,
    waiting:
      session !== null && !off && ev[EVENT_KEY[session]] === null && eligibleFor(session, ev),
  };
}

export function matchesFilter(filter: DayFilter, s: Summary, f: DayFacts): boolean {
  switch (filter) {
    case "all":
      return true;
    case "present":
      return f.present;
    case "absent":
      return s.status === "absent";
    case "late":
      return f.late > 0;
    case "pending":
      return s.status === "pending";
    case "waiting":
      return f.waiting;
    case "working":
      return f.working;
    case "break":
      return f.onBreak;
    case "overtime":
      return f.overtime > 0;
    case "early":
      return s.earlyDeparture > 0;
    case "missing":
      return f.missing.length > 0;
    case "leave":
      return s.status === "leave";
  }
}

/** An optional shift appears when a saved worker-day contains work evidence. */
export function hasShiftActivity(summary: Summary, shift: "day" | "night") {
  return (
    summary.shiftType === shift &&
    (summary.worked > 0 ||
      Object.values(summary.events).some((minute) => minute !== null) ||
      summary.status === "present" ||
      summary.status === "half_day")
  );
}
