import { overlapMinutes, toMinutes, type DayEvents, type Policy } from "./attendance-rules";

export type ManualPunches = DayEvents & { oi: number | null; oo: number | null };

export function manualWorkMinutes(
  punches: ManualPunches,
  policy: Policy,
  breakMinutes?: number | null,
  allowOvernightDay = false,
) {
  const { mi, mo, ai, fo, oi, oo } = punches;
  const intervals = [
    [mi, policy.breakPaid && mo === null && ai === null ? fo : mo],
    [ai, policy.breakPaid && mi !== null && mo === null && ai === null ? null : fo],
    [oi, oo],
  ] as const;
  if (mi === null && ai === null) return null;
  const morningStart = toMinutes(policy.morningStart);
  const morningEnd = toMinutes(policy.morningEnd);
  const afternoonStart = toMinutes(policy.afternoonStart);
  const regularEnd = toMinutes(policy.regularEnd);
  const threshold = toMinutes(policy.overtimeThreshold);
  const overtimeFloor = Math.max(
    regularEnd,
    policy.overtimeMethod === "from_regular_end" ? regularEnd : threshold,
  );
  let previousEnd = 0;
  let firstStart: number | null = null;
  let gaps = 0;
  let paidGaps = 0;
  let worked = 0;
  let regularMinutes = 0;
  let overtimeMinutes = 0;
  for (const [start, end] of intervals) {
    if (start === null && end === null) continue;
    if (
      start === null ||
      end === null ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < previousEnd ||
      start >= end ||
      end >= (regularEnd >= 1440 || allowOvernightDay ? 2880 : 1440)
    )
      return null;
    if (firstStart === null) firstStart = start;
    else {
      gaps += start - previousEnd;
      if (policy.breakPaid)
        paidGaps += overlapMinutes(previousEnd, start, morningEnd, afternoonStart);
    }
    previousEnd = end;
    worked += end - start;
    regularMinutes += policy.breakPaid
      ? overlapMinutes(start, end, morningStart, regularEnd)
      : overlapMinutes(start, end, morningStart, morningEnd) +
        overlapMinutes(start, end, afternoonStart, regularEnd);
    if (end > threshold) overtimeMinutes += Math.max(0, end - Math.max(start, overtimeFloor));
    if (!policy.breakPaid && policy.workedBreakOvertime)
      overtimeMinutes += Math.max(0, Math.min(end, afternoonStart) - Math.max(start, morningEnd));
  }
  if (
    firstStart === null ||
    previousEnd - firstStart > 1440 ||
    (breakMinutes != null &&
      (!Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes >= 1440))
  )
    return null;
  const paidWindow = policy.breakPaid
    ? overlapMinutes(firstStart, previousEnd, morningEnd, afternoonStart)
    : 0;
  worked += paidGaps;
  regularMinutes += paidGaps;
  let extra = Math.max(0, (breakMinutes ?? 0) - (gaps - paidGaps + paidWindow));
  if (extra >= worked) return null;
  const net = worked - extra;
  const regularBreak = Math.min(regularMinutes, extra);
  extra -= regularBreak;
  const additional = worked - regularMinutes - overtimeMinutes;
  if (additional < 0) return null;
  const additionalBreak = Math.min(additional, extra);
  return {
    regularMinutes: regularMinutes - regularBreak,
    additionalMinutes: additional - additionalBreak,
    overtimeMinutes: net - (regularMinutes - regularBreak) - (additional - additionalBreak),
  };
}
