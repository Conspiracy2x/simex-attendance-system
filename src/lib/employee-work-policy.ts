import {
  toMinutes,
  type NightShiftSchedule,
  type Policy,
  type ShiftType,
} from "./attendance-rules";
import { shiftPolicy } from "./site-shifts";

export type WorkMethod = "standard" | "fixed" | "recorded";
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
  const fixed = work?.method === "fixed" ? work[shift] : undefined;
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
