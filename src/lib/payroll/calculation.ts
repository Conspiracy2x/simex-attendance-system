import {
  fixedPayMinutes,
  fixedPayPunches,
  type EmployeeWorkPolicy,
} from "@/lib/employee-work-policy";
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

export const SALARY_ELIGIBILITY_START = "2026-12-26";

export interface PayrollDayInput {
  salaryEligibility?: { eligible: boolean; effectiveFrom: string } | null;
  fixedAbsenceConfirmed?: boolean;
  absenceDecision?: { status: "deduct" | "waive"; amount: string } | null;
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
      const eligibility = date >= SALARY_ELIGIBILITY_START ? day.salaryEligibility : undefined;
      if (eligibility === null) {
        issues.push(`${date}: configure this employee’s overtime eligibility before finalizing.`);
        return [];
      }
      const fixedSalary = eligibility?.eligible === false;
      const hourlySalary = eligibility?.eligible === true;
      const policy = day.payrollPolicy ?? input.policy;
      if (!policy.confirmed) issues.push("Payroll policy requires management confirmation.");
      const isNight = day.shiftType === "night" || day.historical?.shiftType === "night";
      const work = day.workPolicy;
      const fixed = !eligibility && work?.method === "fixed";
      const fixedPay = !eligibility && work?.method === "fixed_pay";
      const recorded = !eligibility && work?.method === "recorded";
      const manual = fixedPay || work?.overtime === "manual";
      const normalRateOvertime =
        hourlySalary || !!work || isNight || day.attendancePolicy.normalRateOvertime === true;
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
      const basis = fixedSalary
        ? "monthly"
        : hourlySalary
          ? "hourly"
          : salary.method === "custom"
            ? salary.customBasis
            : salary.method;
      if (fixedPay && basis !== "monthly") {
        issues.push(`${date}: fixed monthly salary requires a monthly salary structure.`);
        return [];
      }
      const workbookValidated = day.historical?.punches?.workbookValidated === true;
      const historical =
        !fixedPay &&
        day.historical?.punches &&
        !("oi" in day.historical.punches) &&
        !workbookValidated
          ? undefined
          : day.historical;
      const attendance = summarizeDay(
        workbookValidated || (fixedPay && historical) ? NO_EVENTS : events,
        fixedPay ? { ...day.attendancePolicy, workedBreakOvertime: true } : day.attendancePolicy,
        context,
      );
      const actualMinutes = historical
        ? historical.regularMinutes + historical.additionalMinutes + historical.overtimeMinutes
        : attendance.worked;
      const derivedStatus =
        day.historical?.status === "half_day"
          ? "half_day"
          : (historical?.status ??
            (fixedPay && attendance.status === "half_day" && context.leave !== "half"
              ? "present"
              : attendance.status));
      const status =
        derivedStatus === "absent" && day.absenceConfirmed === false ? "pending" : derivedStatus;
      const actualPunches =
        historical?.punches ??
        (historical
          ? NO_EVENTS
          : {
              mi: events.mi === null ? null : events.mi % 1440,
              mo: events.mo === null ? null : events.mo % 1440,
              ai: events.ai === null ? null : events.ai % 1440,
              fo: events.fo === null ? null : events.fo % 1440,
            });
      const fixedActual =
        fixedPay || (fixedSalary && work?.method === "fixed_pay")
          ? fixedPayPunches(
              actualPunches,
              historical?.punches?.breakMinutes ?? historical?.breakMinutes,
            )
          : null;
      const validTimes = (
        workbookValidated || (fixedPay && historical)
          ? []
          : [events.mi, events.mo, events.ai, events.fo]
      ).filter((value): value is number => value !== null);
      if (
        validTimes.some((value) => !quantity(value, 0, isNight ? 2_879 : 1_440)) ||
        validTimes.some((value, i) => i > 0 && value < validTimes[i - 1]!) ||
        (!fixedSalary && attendance.missing.length) ||
        fixedActual?.invalid ||
        (!fixedSalary && !fixedPay && !recorded && attendance.exceedsMax) ||
        (!fixedPay &&
          day.historical?.punches &&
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

      const approvedMinutes =
        day.overtimeApproval?.status === "approved" ? day.overtimeApproval.minutes : 0;
      const eligibleOvertimeMinutes = fixedPay
        ? (historical?.overtimeMinutes ?? (day.overtimeApproval?.reason ? approvedMinutes : 0))
        : historical
          ? historical.overtimeMinutes
          : recorded
            ? 0
            : Math.min(actualMinutes, attendance.overtime);
      const approval = hourlySalary
        ? day.overtimeApproval
        : ((work?.overtime === "automatic"
            ? undefined
            : manual && !day.overtimeApproval?.reason
              ? undefined
              : day.overtimeApproval) ??
          (!manual && historical?.overtimeReviewed
            ? { status: "approved", minutes: historical.overtimeMinutes }
            : undefined));
      const shiftApproval = isNight || (historical?.source === "excel" && !!historical.shiftType);
      const overtimeNeedsApproval =
        hourlySalary ||
        (work
          ? manual
          : shiftApproval ||
            policy.overtime.approvalRequired ||
            policy.overtime.eligibility === "approved_minutes");
      const upper = hourlySalary
        ? eligibleOvertimeMinutes
        : fixedPay
          ? Math.min(eligibleOvertimeMinutes, fixedActual?.minutes ?? (historical ? 1440 : 0))
          : manual && recorded && !historical
            ? actualMinutes
            : work || shiftApproval || policy.overtime.eligibility === "attendance_policy"
              ? eligibleOvertimeMinutes
              : actualMinutes;
      const approvedForPay = approval?.status === "approved" ? approval.minutes : 0;
      if (!fixedSalary && !quantity(approvedForPay, 0, upper))
        issues.push(`${date}: overtime approval exceeds eligible work.`);
      if (
        !fixedSalary &&
        (hourlySalary ||
          (manual
            ? !!historical
            : !work &&
              (shiftApproval ||
                policy.overtime.approvalRequired ||
                (historical && policy.overtime.eligibility === "approved_minutes")))) &&
        eligibleOvertimeMinutes > 0 &&
        !approval
      )
        issues.push(`${date}: overtime approval is pending.`);
      const payableOvertimeMinutes =
        fixedSalary || !overtimeValid
          ? 0
          : overtimeNeedsApproval
            ? quantity(approvedForPay, 0, upper)
              ? approvedForPay
              : 0
            : eligibleOvertimeMinutes;

      const nonRegularMinutes = Math.max(
        (historical?.additionalMinutes ?? attendance.additional ?? 0) + eligibleOvertimeMinutes,
        payableOvertimeMinutes,
      );
      const regularMinutes = fixedPay
        ? fixedPayMinutes(status)
        : fixed || recorded
          ? (historical?.regularMinutes ??
            (recorded ? actualMinutes - payableOvertimeMinutes : attendance.regular))
          : actualMinutes - nonRegularMinutes;
      const additionalMinutes = fixedPay
        ? 0
        : fixed || recorded
          ? (historical?.additionalMinutes ?? (recorded ? 0 : (attendance.additional ?? 0)))
          : Math.max(0, nonRegularMinutes - eligibleOvertimeMinutes);
      const leaveUnits = context.leave === "full" ? 2 : context.leave === "half" ? 1 : 0;
      const workedUnits = status === "present" ? 2 : status === "half_day" ? 1 : 0;
      const leaveCredit =
        policy.payApprovedLeave && !day.unpaidLeave ? Math.min(2 - workedUnits, leaveUnits) : 0;
      const holidayCredit =
        policy.payHolidays && context.holiday ? 2 - workedUnits - leaveCredit : 0;
      const payableDayUnits = workedUnits + leaveCredit + holidayCredit;
      const dailyPayable = fixedPay ? 480 : salary.standardDailyMinutes;
      const regularPayableMinutes = fixedPay
        ? regularMinutes
        : fixed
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
      const creditMinutes = roundRatio(BigInt((leaveCredit + holidayCredit) * dailyPayable), 2n);
      const payableMinutes = fixedSalary
        ? 0n
        : hourlySalary
          ? BigInt(Math.max(0, regularMinutes) + additionalMinutes)
          : BigInt(regularPayableMinutes) + creditMinutes;
      const absentUnits =
        context.workingDay && day.absenceConfirmed !== false ? 2 - workedUnits - leaveCredit : 0;
      const hourlyNumerator = hourlySalary
        ? salary.monthlyBasic * 60n
        : (salary.hourlyRate ?? salary.monthlyBasic * 60n);
      const hourlyDenominator =
        hourlySalary || salary.hourlyRate === undefined ? BigInt(salary.monthlyMinutes) : 1n;
      const dailyNumerator = salary.dailyRate ?? salary.monthlyBasic;
      const dailyDenominator = salary.dailyRate === undefined ? BigInt(salary.salaryDays) : 1n;
      const key = JSON.stringify(eligibility ? [salary.id, basis] : [salary.id]);
      const overtimeKey = JSON.stringify([key, policy.versionId, normalRateOvertime]);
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
      const unauthorized = fixedSalary && !context.leave && (day.fixedAbsenceConfirmed ?? false);
      const decision = day.absenceDecision;
      if (unauthorized && !decision)
        issues.push(`${date}: review this unauthorized absence before finalizing.`);
      const unauthorizedDeduction =
        unauthorized && decision?.status === "deduct" ? BigInt(decision.amount) : 0n;
      const absenceDeduction = fixedSalary
        ? unauthorizedDeduction
        : basis === "monthly"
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
          ...(eligibility
            ? {
                salaryMethod: basis,
                overtimeEligible: eligibility.eligible,
                salaryEligibilityFrom: eligibility.effectiveFrom,
                monthlyBasic: salary.monthlyBasic,
                ...(hourlySalary ? { standardMonthlyMinutes: salary.monthlyMinutes } : {}),
                fixedEarnings: fixedSalary ? regularEarnings : 0n,
                hourlyEarnings: hourlySalary ? regularEarnings : 0n,
                nonPayableExtraMinutes:
                  eligibleOvertimeMinutes -
                  payableOvertimeMinutes +
                  (fixedSalary ? additionalMinutes : 0),
                ...(eligibleOvertimeMinutes > 0
                  ? {
                      overtimeReviewStatus: fixedSalary
                        ? "not payable"
                        : (approval?.status ?? "pending"),
                    }
                  : {}),
                unauthorizedDeduction,
              }
            : {}),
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
          actualMinutes:
            fixedPay || (fixedSalary && work?.method === "fixed_pay")
              ? (fixedActual?.minutes ?? (fixedPayMinutes(status) ? null : 0))
              : fixedSalary &&
                  historical &&
                  !historical.punches &&
                  (status === "present" || status === "half_day")
                ? null
                : actualMinutes,
          regularMinutes,
          ...(fixedPay ? { regularPayableMinutes } : {}),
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
          ...(overtimeValid
            ? {
                effectiveOvertimeRate:
                  overtimeOverride ??
                  roundRatio(
                    hourlyNumerator * BigInt(rate.kind === "multiplier" ? rate.basisPoints : 0),
                    hourlyDenominator * 10_000n,
                  ),
              }
            : {}),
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
  const fixedEarnings = days.reduce((sum, day) => sum + (day.fixedEarnings ?? 0n), 0n);
  const hourlyEarnings = days.reduce((sum, day) => sum + (day.hourlyEarnings ?? 0n), 0n);
  const unauthorizedDeductions = days.reduce(
    (sum, day) => sum + (day.unauthorizedDeduction ?? 0n),
    0n,
  );
  if (unauthorizedDeductions > fixedEarnings)
    issues.push("Unauthorized absence deductions exceed the prorated fixed salary.");
  let deductions = days.reduce((sum, day) => sum + day.absenceDeduction, 0n);
  let advance = 0n;
  const seenAdjustments = new Set<string>();
  for (const item of input.adjustments) {
    if (seenAdjustments.has(item.id) || item.amount <= 0n || !item.reason.trim()) {
      issues.push("A payroll adjustment is invalid or duplicated.");
      continue;
    }
    seenAdjustments.add(item.id);
    if (item.kind === "allowance") allowances += item.amount;
    else {
      deductions += item.amount;
      if (item.kind === "advance") advance += item.amount;
    }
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
    ...(days.some((day) => day.salaryMethod !== undefined)
      ? { fixedEarnings, hourlyEarnings, unauthorizedDeductions }
      : {}),
    advance,
    gross,
    net,
    issues: [...new Set(issues)],
  };
}
