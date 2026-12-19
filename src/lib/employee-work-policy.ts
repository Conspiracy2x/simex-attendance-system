import {
  toMinutes,
  type DayEvents,
  type NightShiftSchedule,
  type Policy,
  type ShiftType,
} from "./attendance-rules";
import { shiftPolicy } from "./site-shifts";

export type WorkMethod = "standard" | "fixed" | "recorded" | "fixed_pay";
export type OvertimeMode = "automatic" | "manual";
export type FixedSchedule = NightShiftSchedule & { paid: boolean };
export interface EmployeeWorkPolicy {
  method: WorkMethod;
  overtime: OvertimeMode;
  day?: FixedSchedule;
  night?: FixedSchedule;
}
export interface WorkPolicyVersion {
  employeeId: string;
  effectiveFrom: string;
  policy: EmployeeWorkPolicy;
}

export const WORK_METHOD = {
  standard: "Standard Shift Hours",
  fixed: "Fixed Working Schedule",
  fixed_pay: "Fixed Monthly Salary · 8 Payable Hours",
  recorded: "Recorded Working Hours",
} as const;
export const FIXED_DAY: FixedSchedule = {
  start: "07:00",
  breakStart: "12:00",
  breakEnd: "14:00",
  end: "17:00",
  paid: false,
};
export const FIXED_OVERNIGHT: FixedSchedule = {
  start: "20:00",
  breakStart: "00:00",
  breakEnd: "01:00",
  end: "05:00",
  paid: true,
};

export function workPolicyOn(
  index: ReadonlyMap<string, readonly WorkPolicyVersion[]> | undefined,
  employeeId: string,
  date: string,
) {
  return index?.get(employeeId)?.find((entry) => entry.effectiveFrom <= date)?.policy;
}

export function employeeShiftPolicy(base: Policy, shift: ShiftType, work?: EmployeeWorkPolicy) {
  const fixed = work?.method === "fixed" || work?.method === "fixed_pay" ? work[shift] : undefined;
  if (!fixed) return shiftPolicy(base, shift);
  if (shift === "night")
    return shiftPolicy(
      { ...base, nightShift: fixed, nightBreakPaid: fixed.paid, workedBreakOvertime: false },
      shift,
    );
  return shiftPolicy(
    {
      ...base,
      dayBreakPaid: fixed.paid,
      workedBreakOvertime: false,
      morningOpen: fixed.start,
      morningStart: fixed.start,
      morningEnd: fixed.breakStart,
      afternoonOpen: fixed.breakEnd,
      afternoonStart: fixed.breakEnd,
      regularEnd: fixed.end,
      overtimeThreshold: fixed.end,
      overtimeMethod: "after_threshold",
    },
    shift,
  );
}

export function regularShiftMinutes(policy: Policy) {
  return (
    toMinutes(policy.regularEnd) -
    toMinutes(policy.morningStart) -
    (policy.breakPaid ? 0 : toMinutes(policy.afternoonStart) - toMinutes(policy.morningEnd))
  );
}

export function fixedPayMinutes(status: string) {
  return status === "present" ? 480 : status === "half_day" ? 240 : 0;
}

/** Report actual work only when the recorded punches and break give a duration. */
export function fixedPayPunches(punches: DayEvents, breakMinutes: number | null | undefined) {
  const { mi, mo, ai, fo } = punches;
  const outerPair = mi !== null && fo !== null && mo === null && ai === null;
  const values = [mi, mo, ai, fo].filter((value): value is number => value !== null);
  let offset = 0;
  const times = values.map((value, i) => {
    if (i > 0 && value < values[i - 1]!) offset += 1440;
    return value + offset;
  });
  const gap = times.length === 4 ? times[2]! - times[1]! : 0;
  const complete =
    outerPair ||
    ((mi === null) === (mo === null) && (ai === null) === (fo === null) && values.length >= 2);
  const elapsed = times.length ? times.at(-1)! - times[0]! : 0;
  const minutes = complete ? elapsed - Math.max(gap, breakMinutes ?? 0) : null;
  const invalid =
    values.some((value) => !Number.isInteger(value) || value < 0 || value >= 1440) ||
    !Number.isInteger(breakMinutes ?? 0) ||
    (breakMinutes ?? 0) < 0 ||
    (breakMinutes ?? 0) >= 1440 ||
    (mi !== null && mi === mo) ||
    (ai !== null && ai === fo) ||
    elapsed > 1440 ||
    (minutes !== null && minutes <= 0);
  return { minutes, invalid, overnight: offset > 0, hasPunch: !!times.length };
}
