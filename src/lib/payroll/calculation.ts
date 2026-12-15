import type { EmployeeWorkPolicy } from "@/lib/employee-work-policy";
import type { HistoricalHours } from "./historical-types";
import {
  NO_EVENTS,
  summarizeDay,
  type DayContext,
  type DayEvents,
  type ShiftType,
  type Policy,
} from "@/lib/attendance-rules";

import { roundRatio, type Money } from "./money";

export const PAYROLL_CATEGORIES = ["staff", "operator", "helper", "worker", "custom"] as const;
export const PAYROLL_METHODS = ["monthly", "hourly", "daily", "custom"] as const;
type Basis = Exclude<(typeof PAYROLL_METHODS)[number], "custom">;

export interface SalaryVersion {
  id: string;
  effectiveFrom: string;
  siteId?: string;
  category: (typeof PAYROLL_CATEGORIES)[number];
  method: (typeof PAYROLL_METHODS)[number];
  customBasis?: Basis;
  monthlyBasic: Money;
  monthlyMinutes: number;
  salaryDays: number;
  standardDailyMinutes: number;
  hourlyRate?: Money;
  dailyRate?: Money;
  overtimeHourlyRate?: Money;
  allowances: readonly {
    id: string;
    basis: "monthly" | "daily" | "prorated";
    amount: Money;
  }[];
}

export interface PayrollPolicy {
  versionId: string;
  confirmed: boolean;
  overtime: {
    eligibility: "attendance_policy" | "approved_minutes";
    approvalRequired: boolean;
    rate: { kind: "fixed"; hourly: Money } | { kind: "multiplier"; basisPoints: number };
  };
  payAdditionalAtRegularRate: boolean;
  payApprovedLeave: boolean;
  payHolidays: boolean;
}

export interface PayrollDayInput {
  date: string;
  shiftType?: ShiftType;
  events: DayEvents;
  siteId?: string;
  payrollPolicy?: PayrollPolicy;
  attendancePolicy: Policy;
  workPolicy?: EmployeeWorkPolicy;
  context: DayContext;
  unpaidLeave?: boolean;
  absenceConfirmed?: boolean;
  historical?: HistoricalHours;
  overtimeApproval?: { status: "approved" | "rejected"; minutes: number; reason?: string };
}

export interface PayrollAdjustment {
  id: string;
  kind: "allowance" | "deduction" | "advance";
  amount: Money;
  reason: string;
}

function quantity(value: number, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function validSalary(version: SalaryVersion): boolean {
  return (
    version.monthlyBasic >= 0n &&
    quantity(version.monthlyMinutes, 1, 31 * 24 * 60) &&
    quantity(version.salaryDays, 1, 31) &&
    quantity(version.standardDailyMinutes, 1, 24 * 60) &&
    (version.hourlyRate === undefined || version.hourlyRate >= 0n) &&
    (version.dailyRate === undefined || version.dailyRate >= 0n) &&
    (version.overtimeHourlyRate === undefined || version.overtimeHourlyRate >= 0n) &&
    (version.method !== "custom" || version.customBasis !== undefined) &&
    new Set(version.allowances.map((allowance) => allowance.id)).size ===
      version.allowances.length &&
    version.allowances.every((allowance) => allowance.amount >= 0n)
  );
}

/** Allocates rounding remainders within each revision and component, in date order. */
function cumulativeRound() {
  const running = new Map<string, bigint>();
  return (key: string, numerator: bigint, denominator: bigint): Money => {
    const before = running.get(key) ?? 0n;
    const after = before + numerator;
    running.set(key, after);
    return roundRatio(after, denominator) - roundRatio(before, denominator);
  };
}

export function calculatePayroll(input: {
  policy: PayrollPolicy;
  versions: readonly SalaryVersion[];
  days: readonly PayrollDayInput[];
  calendarDays: number;
  adjustments: readonly PayrollAdjustment[];
}) {
  const issues: string[] = [];
  const calendarValid = quantity(input.calendarDays, 28, 31);
  const versions = [...input.versions].sort((a, b) =>
    b.effectiveFrom.localeCompare(a.effectiveFrom),
  );
  if (!calendarValid) issues.push("Invalid payroll calendar.");
  if (
    new Set(versions.map((version) => JSON.stringify([version.siteId, version.effectiveFrom])))
      .size !== versions.length ||
    new Set(versions.map((version) => version.id)).size !== versions.length
  )
    issues.push("Salary revisions contain duplicate IDs or effective dates.");
  if (!input.days.length) issues.push("No payroll dates were supplied.");

  const round = cumulativeRound();
  const seenDates = new Set<string>();
  let previousSalary: SalaryVersion | undefined;
  let lastRecordedEnd = Number.NEGATIVE_INFINITY;
  const days = [...input.days]
    .sort((a, b) => a.date.localeCompare(b.date))
    .flatMap((day) => {
      const { date, context, events } = day;
      if (seenDates.has(date)) {
        issues.push(`${date}: duplicate attendance inputs.`);
        return [];
      }
      seenDates.add(date);
      const policy = day.payrollPolicy ?? input.policy;
      if (!policy.confirmed) issues.push("Payroll policy requires management confirmation.");
      const isNight = day.shiftType === "night" || day.historical?.shiftType === "night";
      const work = day.workPolicy;
      const fixed = work?.method === "fixed";
      const recorded = work?.method === "recorded";
      const manual = work?.overtime === "manual";
      const normalRateOvertime =
        !!work || isNight || day.attendancePolicy.normalRateOvertime === true;
      const rate = normalRateOvertime
        ? { kind: "multiplier" as const, basisPoints: 10_000 }
        : policy.overtime.rate;
      const overtimeValid =
        rate.kind === "fixed" ? rate.hourly >= 0n : quantity(rate.basisPoints, 1, 100_000);
      if (!overtimeValid) issues.push("Invalid overtime rate.");
      const salary =
        versions.find(
          (version) => version.siteId === day.siteId && version.effectiveFrom <= date,
        ) ?? previousSalary;

      if (!salary || !validSalary(salary)) {
        issues.push(`${date}: missing or invalid salary structure.`);
        return [];
      }
      previousSalary = salary;
      const workbookValidated = day.historical?.punches?.workbookValidated === true;
      const historical =
        day.historical?.punches && !("oi" in day.historical.punches) && !workbookValidated
          ? undefined
          : day.historical;
      const attendance = summarizeDay(
        workbookValidated ? NO_EVENTS : events,
        day.attendancePolicy,
        context,
      );
      const actualMinutes = historical
        ? historical.regularMinutes + historical.additionalMinutes + historical.overtimeMinutes
        : attendance.worked;
      const derivedStatus =
        day.historical?.status === "half_day"
          ? "half_day"
          : (historical?.status ?? attendance.status);
      const status =
        derivedStatus === "absent" && day.absenceConfirmed === false ? "pending" : derivedStatus;
      const validTimes = (
        workbookValidated ? [] : [events.mi, events.mo, events.ai, events.fo]
      ).filter((value): value is number => value !== null);
      if (
        validTimes.some((value) => !quantity(value, 0, isNight ? 2_879 : 1_440)) ||
        validTimes.some((value, i) => i > 0 && value < validTimes[i - 1]!) ||
        attendance.missing.length ||
        (!recorded && attendance.exceedsMax) ||
        (day.historical?.punches &&
          "oi" in day.historical.punches &&
          actualMinutes > (recorded ? 1440 : day.attendancePolicy.maxDailyMinutes)) ||
        (context.leave === "full" && (validTimes.length || (historical && actualMinutes > 0)))
      ) {
        issues.push(`${date}: attendance requires review.`);
        return [];
      }
      if (context.closed !== "past") {
        issues.push(`${date}: attendance day is still open.`);
        return [];
      }

      if (day.absenceConfirmed !== undefined) {
        const punches = [events.mi, events.mo, events.ai, events.fo].filter(
          (value): value is number => value !== null && quantity(value, 0, 2_879),
        );
        if (punches.length >= 2) {
          const dayStart = Date.parse(date) / 60_000;
          const start = dayStart + Math.min(...punches);
          const end = dayStart + Math.max(...punches);
          if (start < lastRecordedEnd) {
            issues.push(
              `${date}: recorded hours overlap the previous work date. Review both shifts.`,
            );
            return [];
          }
          lastRecordedEnd = Math.max(lastRecordedEnd, end);
        }
      }

      const eligibleOvertimeMinutes = historical
        ? historical.overtimeMinutes
        : recorded
          ? 0
          : Math.min(actualMinutes, attendance.overtime);
      const approval =
        (work?.overtime === "automatic"
          ? undefined
          : manual && !day.overtimeApproval?.reason
            ? undefined
            : day.overtimeApproval) ??
        (!manual && historical?.overtimeReviewed
          ? { status: "approved", minutes: historical.overtimeMinutes }
          : undefined);
      const shiftApproval = isNight || (historical?.source === "excel" && !!historical.shiftType);
      const overtimeNeedsApproval = work
        ? manual
        : shiftApproval ||
          policy.overtime.approvalRequired ||
          policy.overtime.eligibility === "approved_minutes";
      const upper =
        manual && recorded && !historical
          ? actualMinutes
          : work || shiftApproval || policy.overtime.eligibility === "attendance_policy"
            ? eligibleOvertimeMinutes
            : actualMinutes;
      const approvedMinutes = approval?.status === "approved" ? approval.minutes : 0;
      if (!quantity(approvedMinutes, 0, upper))
        issues.push(`${date}: overtime approval exceeds eligible work.`);
      if (
        (manual
          ? !!historical
          : !work &&
            (shiftApproval ||
              policy.overtime.approvalRequired ||
              (historical && policy.overtime.eligibility === "approved_minutes"))) &&
        eligibleOvertimeMinutes > 0 &&
        !approval
      )
        issues.push(`${date}: overtime approval is pending.`);
      const payableOvertimeMinutes = !overtimeValid
        ? 0
        : overtimeNeedsApproval
          ? quantity(approvedMinutes, 0, upper)
            ? approvedMinutes
            : 0
          : eligibleOvertimeMinutes;

      const nonRegularMinutes = Math.max(
        (historical?.additionalMinutes ?? attendance.additional ?? 0) + eligibleOvertimeMinutes,
        payableOvertimeMinutes,
      );
      const regularMinutes =
        fixed || recorded
          ? (historical?.regularMinutes ??
            (recorded ? actualMinutes - payableOvertimeMinutes : attendance.regular))
          : actualMinutes - nonRegularMinutes;
      const additionalMinutes =
        fixed || recorded
          ? (historical?.additionalMinutes ?? (recorded ? 0 : (attendance.additional ?? 0)))
          : Math.max(0, nonRegularMinutes - eligibleOvertimeMinutes);
      const leaveUnits = context.leave === "full" ? 2 : context.leave === "half" ? 1 : 0;
      const workedUnits = status === "present" ? 2 : status === "half_day" ? 1 : 0;
      const leaveCredit =
        policy.payApprovedLeave && !day.unpaidLeave ? Math.min(2 - workedUnits, leaveUnits) : 0;
      const holidayCredit =
        policy.payHolidays && context.holiday ? 2 - workedUnits - leaveCredit : 0;
      const payableDayUnits = workedUnits + leaveCredit + holidayCredit;
      const regularPayableMinutes = fixed
        ? Math.min(regularMinutes, salary.standardDailyMinutes)
        : recorded
          ? regularMinutes + additionalMinutes
          : regularMinutes +
            (policy.payAdditionalAtRegularRate
              ? nonRegularMinutes -
                Math.max(
                  payableOvertimeMinutes,
                  shiftApproval || manual ? eligibleOvertimeMinutes : 0,
                )
              : 0);
      const creditMinutes = roundRatio(
        BigInt((leaveCredit + holidayCredit) * salary.standardDailyMinutes),
        2n,
      );
      const payableMinutes = BigInt(regularPayableMinutes) + creditMinutes;
      const absentUnits =
        context.workingDay && day.absenceConfirmed !== false ? 2 - workedUnits - leaveCredit : 0;
      const basis = salary.method === "custom" ? salary.customBasis : salary.method;
      const hourlyNumerator = salary.hourlyRate ?? salary.monthlyBasic * 60n;
      const hourlyDenominator =
        salary.hourlyRate === undefined ? BigInt(salary.monthlyMinutes) : 1n;
      const dailyNumerator = salary.dailyRate ?? salary.monthlyBasic;
      const dailyDenominator = salary.dailyRate === undefined ? BigInt(salary.salaryDays) : 1n;
      const key = JSON.stringify([salary.id]);
      const overtimeKey = JSON.stringify([salary.id, policy.versionId, normalRateOvertime]);
      let regularEarnings: Money;
      switch (basis) {
        case "monthly":
          regularEarnings = calendarValid
            ? round(`${key}:monthly`, salary.monthlyBasic, BigInt(input.calendarDays))
            : 0n;
          break;
        case "daily":
          regularEarnings = round(
            `${key}:daily`,
            dailyNumerator * BigInt(payableDayUnits),
            dailyDenominator * 2n,
          );
          break;
        default:
          regularEarnings = round(
            `${key}:hourly`,
            hourlyNumerator * payableMinutes,
            hourlyDenominator * 60n,
          );
          break;
      }
      const absenceDeduction =
        basis === "monthly"
          ? round(`${key}:absence`, dailyNumerator * BigInt(absentUnits), dailyDenominator * 2n)
          : 0n;
      const overtimeOverride = normalRateOvertime
        ? undefined
        : (salary.overtimeHourlyRate ?? (rate.kind === "fixed" ? rate.hourly : undefined));
      const overtimeEarnings = !overtimeValid
        ? 0n
        : overtimeOverride !== undefined
          ? round(`${overtimeKey}:overtime`, overtimeOverride * BigInt(payableOvertimeMinutes), 60n)
          : round(
              `${overtimeKey}:overtime`,
              hourlyNumerator *
                BigInt(rate.kind === "multiplier" ? rate.basisPoints : 0) *
                BigInt(payableOvertimeMinutes),
              hourlyDenominator * 600_000n,
            );
      const allowances = salary.allowances.map((allowance) => {
        const units = allowance.basis === "monthly" ? 1 : payableDayUnits;
        const divisor =
          allowance.basis === "monthly"
            ? input.calendarDays
            : allowance.basis === "prorated"
              ? salary.salaryDays * 2
              : 2;
        return {
          id: allowance.id,
          amount: calendarValid
            ? round(
                `${key}:allowance:${allowance.id}`,
                allowance.amount * BigInt(units),
                BigInt(divisor),
              )
            : 0n,
        };
      });
      return [
        {
          date,
          salaryVersionId: salary.id,
          siteId: day.siteId,
          payrollPolicyId: policy.versionId,
          status,
          ...(day.shiftType || day.historical?.shiftType
            ? { shiftType: isNight ? ("night" as const) : ("day" as const) }
            : {}),
          ...(day.historical
            ? { attendanceSource: day.historical.source ?? "historical" }
            : validTimes.length
              ? { attendanceSource: "live" }
              : {}),
          actualMinutes,
          regularMinutes,
          additionalMinutes,
          eligibleOvertimeMinutes,
          payableOvertimeMinutes,
          payableMinutes: Number(payableMinutes) + payableOvertimeMinutes,
          payableDayUnits,
          lateMinutes: attendance.lateMorning + attendance.lateAfternoon,
          earlyMinutes: attendance.earlyDeparture,
          approvedLeaveUnits: leaveUnits,
          holiday: context.holiday,
          hourlyRate: roundRatio(hourlyNumerator, hourlyDenominator),
          regularEarnings,
          overtimeEarnings,
          absenceDeduction,
          allowances,
          net:
            regularEarnings +
            overtimeEarnings -
            absenceDeduction +
            allowances.reduce((sum, item) => sum + item.amount, 0n),
        },
      ];
    });
  const regular = days.reduce((sum, day) => sum + day.regularEarnings, 0n);
  const overtime = days.reduce((sum, day) => sum + day.overtimeEarnings, 0n);
  let allowances = days.reduce(
    (sum, day) => sum + day.allowances.reduce((subtotal, item) => subtotal + item.amount, 0n),
    0n,
  );
  let deductions = days.reduce((sum, day) => sum + day.absenceDeduction, 0n);
  const seenAdjustments = new Set<string>();
  for (const item of input.adjustments) {
    if (seenAdjustments.has(item.id) || item.amount <= 0n || !item.reason.trim()) {
      issues.push("A payroll adjustment is invalid or duplicated.");
      continue;
    }
    seenAdjustments.add(item.id);
    if (item.kind === "allowance") allowances += item.amount;
    else deductions += item.amount;
  }
  const gross = regular + overtime + allowances;
  const net = gross - deductions;
  if (net < 0n) issues.push("Deductions exceed gross earnings.");
  return {
    days,
    regular,
    overtime,
    allowances,
    deductions,
    gross,
    net,
    issues: [...new Set(issues)],
  };
}
