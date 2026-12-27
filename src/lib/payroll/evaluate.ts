import type { HistoricalHours } from "./historical-types";
import { dayContext, minutesOnDate, resolvePolicy, type ShiftType } from "@/lib/attendance-rules";
import {
  calculatePayroll,
  SALARY_ELIGIBILITY_START,
  type PayrollDayInput,
  type SalaryVersion,
  type PayrollPolicy,
} from "./calculation";
import { employeeShiftPolicy, type EmployeeWorkPolicy } from "@/lib/employee-work-policy";
import { nextWorkDate, resolveShiftTimeline } from "@/lib/site-shifts";
import { allocatePayrollExpense } from "./ledger";

interface StructureSource {
  id: string;
  effective_from: string;
  site_id: string;
  category: SalaryVersion["category"];
  method: SalaryVersion["method"];
  custom_basis: SalaryVersion["customBasis"] | null;
  monthly_basic: string;
  monthly_minutes: number;
  salary_days: number;
  daily_minutes: number;
  hourly_rate: string | null;
  daily_rate: string | null;
  overtime_rate: string | null;
  allowances: { id: string; basis: SalaryVersion["allowances"][number]["basis"]; amount: string }[];
}
interface DaySource {
  date: string;
  siteId: string;
  collision: boolean;
  shiftType?: ShiftType;
  explicitAbsenceOnly?: boolean;
  workPolicy?: EmployeeWorkPolicy;
  salaryEligibility?: PayrollDayInput["salaryEligibility"];
  fixedAbsenceConfirmed?: boolean;
  absenceDecision?: PayrollDayInput["absenceDecision"];
  payrollPolicy: PolicySource | null;
  attendancePolicy: unknown;
  workingDays: number[];
  events: Partial<
    Record<"morning_in" | "morning_out" | "afternoon_in" | "final_out", string | null>
  >;
  holidays: { kind: string }[];
  leave: { type: string; halfDay: boolean }[];
  overtime: PayrollDayInput["overtimeApproval"] | null;
  pending: boolean;
  evidence?: unknown[];
  historical?: HistoricalHours;
  historicalConflict?: boolean;
}
type PolicySource = {
  id: string;
  confirmed_at: string | null;
  pay_leave: boolean;
  pay_holidays: boolean;
  pay_additional: boolean;
  overtime_basis: "attendance_policy" | "approved_minutes";
  approval_required: boolean;
  overtime_fixed: string | null;
  overtime_bps: number | null;
};

export interface PayrollEvidence {
  employeeId: string;
  siteId: string;
  month: string;
  today: string;
  calendarDays: number;
  scope: string[];
  versions: StructureSource[];
  days: DaySource[];
  adjustments: {
    id: string;
    siteId: string;
    kind: "allowance" | "deduction";
    amount: string;
    reason: string;
  }[];
  repayments: { id: string; siteId: string; kind: "advance"; amount: string; reason: string }[];
  allocations: { projectId: string; method: "fixed" | "percentage" | "hours"; weight: string }[];
}

function payrollPolicy(source: PolicySource | null): PayrollPolicy {
  return {
    versionId: source?.id ?? "",
    confirmed: !!source?.confirmed_at,
    overtime: {
      eligibility: source?.overtime_basis ?? "approved_minutes",
      approvalRequired: source?.approval_required ?? true,
      rate:
        source?.overtime_fixed != null
          ? { kind: "fixed", hourly: BigInt(source.overtime_fixed) }
          : { kind: "multiplier", basisPoints: source?.overtime_bps ?? 0 },
    },
    payAdditionalAtRegularRate: source?.pay_additional ?? false,
    payApprovedLeave: source?.pay_leave ?? false,
    payHolidays: source?.pay_holidays ?? false,
  };
}

export function evaluatePayroll(evidence: PayrollEvidence) {
  const issues: string[] = [];
  const versions: SalaryVersion[] = evidence.versions.map((version) => ({
    id: version.id,
    effectiveFrom: version.effective_from,
    siteId: version.site_id,
    category: version.category,
    method: version.method,
    ...(version.custom_basis ? { customBasis: version.custom_basis } : {}),
    monthlyBasic: BigInt(version.monthly_basic),
    monthlyMinutes: version.monthly_minutes,
    salaryDays: version.salary_days,
    standardDailyMinutes: version.daily_minutes,
    ...(version.hourly_rate !== null ? { hourlyRate: BigInt(version.hourly_rate) } : {}),
    ...(version.daily_rate !== null ? { dailyRate: BigInt(version.daily_rate) } : {}),
    ...(version.overtime_rate !== null
      ? { overtimeHourlyRate: BigInt(version.overtime_rate) }
      : {}),
    allowances: version.allowances.map((item) => ({ ...item, amount: BigInt(item.amount) })),
  }));
  const days = evidence.days.map((day): PayrollDayInput => {
    const shiftType = day.historical?.shiftType ?? day.shiftType ?? "day";
    const attendancePolicy = employeeShiftPolicy(
      resolvePolicy(day.attendancePolicy),
      shiftType,
      day.workPolicy,
    );
    const context = dayContext({
      date: day.date,
      employeeId: evidence.employeeId,
      siteId: day.siteId,
      workingDays: day.workingDays,
      holidays: day.holidays.map(({ kind }) => ({ day: day.date, site_id: day.siteId, kind })),
      leaves: day.leave.map((item) => ({
        employee_id: evidence.employeeId,
        start_date: day.date,
        end_date: day.date,
        half_day: item.halfDay,
        status: "approved",
      })),
      today: evidence.today,
      nowMinutes: 0,
      policy: attendancePolicy,
    });
    if (!day.payrollPolicy) issues.push(`${day.date}: define a payroll policy for the work site.`);
    if (day.historicalConflict)
      issues.push(
        `${day.date}: imported hours conflict with live attendance or the employee’s work site. Live attendance takes precedence.`,
      );
    if (day.collision)
      issues.push(`${day.date}: split-site attendance needs review before approval.`);
    if ((day.pending && day.salaryEligibility?.eligible !== false) || day.leave.length > 1)
      issues.push(`${day.date}: attendance or leave requires review.`);
    const time = (key: keyof DaySource["events"]) => {
      const raw = day.events[key];
      return raw ? minutesOnDate(Date.parse(raw) / 1000, day.date) : null;
    };
    const openNight =
      shiftType === "night" &&
      day.date >= nextWorkDate(evidence.today, -1) &&
      !day.historical &&
      !day.events.final_out;
    return {
      date: day.date,
      ...(day.shiftType || day.historical?.shiftType ? { shiftType } : {}),
      ...(day.explicitAbsenceOnly
        ? {
            absenceConfirmed:
              day.historical?.status === "absent" ||
              day.historical?.status === "half_day" ||
              day.leave.some((leave) => leave.type === "unpaid"),
          }
        : {}),
      siteId: day.siteId,
      payrollPolicy: payrollPolicy(day.payrollPolicy),
      attendancePolicy,
      ...(day.workPolicy ? { workPolicy: day.workPolicy } : {}),
      ...(day.date >= SALARY_ELIGIBILITY_START
        ? { salaryEligibility: day.salaryEligibility ?? null }
        : {}),
      ...(typeof day.fixedAbsenceConfirmed === "boolean"
        ? { fixedAbsenceConfirmed: day.fixedAbsenceConfirmed }
        : {}),
      ...(day.absenceDecision !== undefined ? { absenceDecision: day.absenceDecision } : {}),
      context: openNight ? { ...context, closed: "open" as const } : context,
      ...(day.leave.some((leave) => leave.type === "unpaid") ? { unpaidLeave: true } : {}),
      events: day.historical?.punches
        ? resolveShiftTimeline(day.historical.punches, shiftType)
        : {
            mi: time("morning_in"),
            mo: time("morning_out"),
            ai: time("afternoon_in"),
            fo: time("final_out"),
          },
      ...(day.overtime ? { overtimeApproval: day.overtime } : {}),
      ...(day.historical ? { historical: day.historical } : {}),
    };
  });
  const result = calculatePayroll({
    versions,
    days,
    calendarDays: evidence.calendarDays,
    policy: payrollPolicy(null),
    adjustments: [...evidence.adjustments, ...evidence.repayments].map((row) => ({
      ...row,
      amount: BigInt(row.amount),
    })),
  });
  const method = evidence.allocations[0]?.method;
  let allocations: ReturnType<typeof allocatePayrollExpense> = [];
  if (method) {
    try {
      allocations = allocatePayrollExpense(
        result.gross,
        method === "fixed"
          ? {
              method,
              rows: evidence.allocations.map(({ projectId, weight }) => ({
                projectId,
                amount: BigInt(weight),
              })),
            }
          : {
              method,
              rows: evidence.allocations.map(({ projectId, weight }) => ({
                projectId,
                weight: Number(weight),
              })),
            },
      );
    } catch (error) {
      issues.push(error instanceof Error ? error.message : "Project allocations require review.");
    }
  }

  if (!method) {
    const totals = new Map<string, bigint>();
    const add = (projectId: string, amount: bigint) =>
      totals.set(projectId, (totals.get(projectId) ?? 0n) + amount);
    for (const day of result.days) {
      add(
        day.siteId ?? evidence.siteId,
        day.regularEarnings +
          day.overtimeEarnings +
          day.allowances.reduce((sum, allowance) => sum + allowance.amount, 0n),
      );
    }
    for (const adjustment of evidence.adjustments) {
      if (adjustment.kind === "allowance") add(adjustment.siteId, BigInt(adjustment.amount));
    }
    allocations = [...totals]
      .filter(([, amount]) => amount > 0n)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([projectId, amount]) => ({ projectId, amount }));
  }
  return {
    ...result,
    calculationVersion: days.some((day) => day.date >= SALARY_ELIGIBILITY_START) ? 3 : 2,
    allocationBasis: method ?? "actual",
    allocations,
    issues: [...new Set([...issues, ...result.issues])],
  };
}
