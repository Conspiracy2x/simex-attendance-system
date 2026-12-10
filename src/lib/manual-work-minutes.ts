import { toMinutes, type DayEvents, type Policy } from "./attendance-rules";

export type ManualPunches = DayEvents & { oi: number | null; oo: number | null };

export function manualWorkMinutes(punches: ManualPunches, policy: Policy) {
  const { mi, mo, ai, fo, oi, oo } = punches;
  const intervals = [
    [mi, mo],
    [ai, fo],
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
      end >= 1440
    )
      return null;
    previousEnd = end;
    worked += end - start;
    regularMinutes +=
      Math.max(0, Math.min(end, morningEnd) - Math.max(start, morningStart)) +
      Math.max(0, Math.min(end, regularEnd) - Math.max(start, afternoonStart));
    if (end > threshold) overtimeMinutes += Math.max(0, end - Math.max(start, overtimeFloor));
  }
  return {
    regularMinutes,
    additionalMinutes: worked - regularMinutes - overtimeMinutes,
    overtimeMinutes,
  };
}
