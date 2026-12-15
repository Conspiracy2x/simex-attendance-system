import {
  DEFAULT_NIGHT_SHIFT,
  toMinutes,
  type DayEvents,
  type NightShiftSchedule,
  type Policy,
  type ShiftType,
} from "./attendance-rules";

export const nextWorkDate = (date: string, days: number) =>
  new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);

function clockOffset(minutes: number) {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

export function nightScheduleValid(schedule: NightShiftSchedule) {
  const start = toMinutes(schedule.start);
  const breakStart = toMinutes(schedule.breakStart);
  const breakEnd = toMinutes(schedule.breakEnd);
  const end = toMinutes(schedule.end);
  return (
    start >= 720 &&
    end < 720 &&
    breakStart !== start &&
    breakEnd !== end &&
    nightOffset(breakStart, start) < nightOffset(breakEnd, start) &&
    nightOffset(breakEnd, start) < nightOffset(end, start)
  );
}

const nightOffset = (time: number, start: number) => (time < start ? time + 1440 : time);

export function shiftPolicy(policy: Policy, shift: ShiftType): Policy {
  if (shift === "day") return policy;
  const schedule =
    policy.nightShift && nightScheduleValid(policy.nightShift)
      ? policy.nightShift
      : DEFAULT_NIGHT_SHIFT;
  const start = toMinutes(schedule.start);
  const firstEnd = nightOffset(toMinutes(schedule.breakStart), start);
  const secondStart = nightOffset(toMinutes(schedule.breakEnd), start);
  const end = nightOffset(toMinutes(schedule.end), start);
  return {
    ...policy,
    morningOpen: clockOffset(start - 30),
    morningStart: clockOffset(start),
    morningEnd: clockOffset(firstEnd),
    afternoonOpen: clockOffset(Math.max(firstEnd, secondStart - 30)),
    afternoonStart: clockOffset(secondStart),
    regularEnd: clockOffset(end),
    overtimeThreshold: clockOffset(end),
    overtimeMethod: "after_threshold",
  };
}

export function shiftClosingMinute(policy: Policy) {
  return Math.min(
    toMinutes(policy.morningOpen) + 1440,
    toMinutes(policy.morningStart) +
      policy.maxDailyMinutes +
      toMinutes(policy.afternoonStart) -
      toMinutes(policy.morningEnd),
  );
}

export function shiftClock(date: string, minutes: number, policy: Policy, shift: ShiftType) {
  if (shift === "night" && minutes < shiftClosingMinute(policy) - 1440)
    return { date: nextWorkDate(date, -1), minutes: minutes + 1440 };
  return { date, minutes };
}

export function resolveShiftTimeline<T extends DayEvents>(punches: T, shift: ShiftType): T {
  if (shift === "day") return punches;
  const cutoff = 720; // Night policies start after midday and end before midday.
  return Object.fromEntries(
    Object.entries(punches).map(([key, minute]) => [
      key,
      ["mi", "mo", "ai", "fo", "oi", "oo"].includes(key) &&
      typeof minute === "number" &&
      minute >= 0 &&
      minute < cutoff
        ? minute + 1440
        : minute,
    ]),
  ) as T;
}
