import {
  DEFAULT_NIGHT_SHIFT,
  LEGACY_NIGHT_SHIFT,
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
    nightOffset(breakStart, start) <= nightOffset(breakEnd, start) &&
    nightOffset(breakEnd, start) < nightOffset(end, start)
  );
}

const nightOffset = (time: number, start: number) => (time < start ? time + 1440 : time);

export function shiftPolicy(policy: Policy, shift: ShiftType): Policy {
  if (shift === "day") return policy.dayBreakPaid ? { ...policy, breakPaid: true } : policy;
  const schedule =
    policy.nightShift && nightScheduleValid(policy.nightShift)
      ? policy.nightShift
      : policy.nightBreakPaid
        ? DEFAULT_NIGHT_SHIFT
        : LEGACY_NIGHT_SHIFT;
  const start = toMinutes(schedule.start);
  const firstEnd = nightOffset(toMinutes(schedule.breakStart), start);
  const secondStart = nightOffset(toMinutes(schedule.breakEnd), start);
  const end = nightOffset(toMinutes(schedule.end), start);
  return {
    ...policy,
    breakPaid: policy.nightBreakPaid === true || firstEnd === secondStart,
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
      (policy.breakPaid ? 0 : toMinutes(policy.afternoonStart) - toMinutes(policy.morningEnd)),
  );
}

export function shiftClock(date: string, minutes: number, policy: Policy, shift: ShiftType) {
  if (shift === "night" && minutes < shiftClosingMinute(policy) - 1440)
    return { date: nextWorkDate(date, -1), minutes: minutes + 1440 };
  return { date, minutes };
}

export function resolveShiftTimeline<T extends DayEvents>(punches: T, shift: ShiftType): T {
  if (shift === "day") {
    // Only the final checkout can roll over. Earlier punch reversals still need review.
    const overtime = punches as T & { oi?: number | null; oo?: number | null };
    const end = overtime.oo != null ? "oo" : punches.fo != null ? "fo" : "mo";
    const checkout = overtime[end];
    const checkIn =
      end === "oo" ? overtime.oi : end === "fo" ? (punches.ai ?? punches.mi) : punches.mi;
    return checkout != null &&
      checkIn != null &&
      checkout >= 0 &&
      checkout < checkIn &&
      checkIn < 1440
      ? { ...punches, [end]: checkout + 1440 }
      : punches;
  }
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

/** Compare the saved clock readings with the effective schedule without changing AM or PM. */
export function detectRecordedShift(
  policy: Policy,
  punches: DayEvents | null,
  explicit?: ShiftType,
  nightRemark = false,
  scheduleFor: (shift: ShiftType) => Policy = (shift) => shiftPolicy(policy, shift),
): { shift?: ShiftType; issue?: string } {
  const rawPairs = punches
    ? ([
        [punches.mi, punches.mo],
        [punches.ai, punches.fo],
      ] as const)
    : [];
  const hasTimes = rawPairs.some(([start, end]) => start !== null || end !== null);
  const matches = (shift: ShiftType) => {
    const schedule = scheduleFor(shift);
    const timed = punches ? resolveShiftTimeline(punches, shift) : null;
    const pairs =
      timed?.mi != null &&
      timed.fo != null &&
      timed.mo === null &&
      timed.ai === null &&
      (schedule.breakPaid || (shift === "day" && timed.fo >= 1440))
        ? ([[timed.mi, timed.fo]] as const)
        : timed
          ? ([
              [timed.mi, timed.mo],
              [timed.ai, timed.fo],
            ] as const)
          : rawPairs;
    const periods = [
      [toMinutes(schedule.morningStart), toMinutes(schedule.morningEnd)],
      [toMinutes(schedule.afternoonStart), toMinutes(schedule.regularEnd)],
    ] as const;
    let previousEnd = -1;
    let overlap = 0;
    for (const [a, b] of pairs) {
      if (a === null && b === null) continue;
      if (a === null || b === null || ![a, b].every(Number.isInteger)) return false;
      const start = a;
      const end = b;
      if (start < previousEnd || end <= start) return false;
      previousEnd = end;
      for (const [from, to] of periods)
        overlap += Math.max(0, Math.min(end, to) - Math.max(start, from));
    }
    return overlap > 0;
  };

  if (explicit) {
    return hasTimes && !matches(explicit)
      ? {
          shift: explicit,
          issue: "The saved times do not match the selected shift. Review the times or shift.",
        }
      : { shift: explicit };
  }
  const day = hasTimes && matches("day");
  const night = hasTimes && matches("night");
  if (nightRemark) {
    if (!hasTimes || night) return { shift: "night" };
    return {
      issue:
        "The Night Shift remark conflicts with the times. Review the times or select the correct shift.",
    };
  }
  if (day !== night) return { shift: day ? "day" : "night" };
  return {
    issue: "Choose Day Shift or Night Shift. The available times do not identify one shift.",
  };
}

/** A clock window suggests a shift for live entry. It never creates attendance or a roster. */
export function suggestLiveShift(minute: number, current: Policy, previous: Policy): ShiftType {
  const night = shiftPolicy(previous, "night");
  const dayOpen = toMinutes(current.morningOpen);
  const nightMorning = minute < shiftClosingMinute(night) - 1440 && minute < dayOpen;
  return nightMorning || minute >= toMinutes(shiftPolicy(current, "night").morningOpen)
    ? "night"
    : "day";
}
