import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY, NO_EVENTS, summarizeDay } from "@/lib/attendance-rules";
import { shiftPolicy } from "@/lib/site-shifts";
import {
  calculatePayroll,
  SALARY_ELIGIBILITY_START as cutover,
  type PayrollDayInput,
  type PayrollPolicy,
  type SalaryVersion,
} from "@/lib/payroll/calculation";

const shift = { ...DEFAULT_POLICY, overtimeThreshold: "17:00", workedBreakOvertime: true };
const context = { closed: "past", leave: null, holiday: false, workingDay: true } as const;
const events = { mi: 420, mo: 720, ai: 840, fo: 1020 };
const day: PayrollDayInput = {
  date: cutover,
  siteId: "site",
  context,
  attendancePolicy: shift,
  events,
  salaryEligibility: { eligible: true, effectiveFrom: cutover },
};
const fixed = { ...day, salaryEligibility: { eligible: false, effectiveFrom: cutover } };
const version: SalaryVersion = {
  id: "salary",
  siteId: "site",
  category: "staff",
  effectiveFrom: "2026-12-01",
  method: "hourly",
  monthlyBasic: 2600000n,
  monthlyMinutes: 208 * 60,
  salaryDays: 26,
  standardDailyMinutes: 480,
  hourlyRate: 22000n,
  overtimeHourlyRate: 33000n,
  allowances: [],
};
const policy: PayrollPolicy = {
  versionId: "legacy-policy",
  confirmed: true,
  overtime: {
    eligibility: "attendance_policy",
    approvalRequired: false,
    rate: { kind: "multiplier", basisPoints: 20000 },
  },
  payApprovedLeave: false,
  payHolidays: false,
  payAdditionalAtRegularRate: false,
};
const calculate = (...days: PayrollDayInput[]) =>
  calculatePayroll({
    versions: [version],
    policy,
    days,
    calendarDays: 31,
    adjustments: [],
  });

describe("effective overtime eligibility", () => {
  it("uses monthly basic divided by individual hours and pays approved overtime at exactly 1×", () => {
    expect(calculate(day)).toMatchObject({ net: 100000n, issues: [] });
    const extended = { ...day, events: { ...events, fo: 1200 } };
    expect(calculate(extended)).toMatchObject({ overtime: 0n, net: 100000n });
    expect(
      calculate({ ...extended, overtimeApproval: { status: "approved", minutes: 180 } }),
    ).toMatchObject({
      net: 137500n,
      overtime: 37500n,
      issues: [],
    });
    expect(calculate({ ...day, events: NO_EVENTS, fixedAbsenceConfirmed: true })).toMatchObject({
      net: 0n,
      deductions: 0n,
    });
  });

  it("applies the 5 PM threshold and treats full and partial lunch work as approval-controlled", () => {
    expect(summarizeDay({ ...events, fo: 1021 }, shift, context).overtime).toBe(1);
    const lunch = { ...day, events: { ...events, mo: 750 } };
    expect(calculate(lunch).days[0]).toMatchObject({
      regularMinutes: 480,
      nonPayableExtraMinutes: 30,
      payableOvertimeMinutes: 0,
    });
    expect(
      calculate({ ...lunch, overtimeApproval: { status: "approved", minutes: 15 } }).days[0],
    ).toMatchObject({
      regularMinutes: 480,
      nonPayableExtraMinutes: 15,
      payableOvertimeMinutes: 15,
      overtimeEarnings: 3125n,
    });
    expect(
      calculate({
        ...day,
        events: { ...events, mo: 840 },
        overtimeApproval: { status: "approved", minutes: 120 },
      }).net,
    ).toBe(125000n);
    expect(
      calculate({ ...lunch, overtimeApproval: { status: "approved", minutes: 31 } }).issues,
    ).toContain(`${cutover}: overtime approval exceeds eligible work.`);
  });

  it("pays the same fixed portion for 8 hours, extended work, and authorized unpaid leave", () => {
    const reference = calculate(fixed);
    expect(reference).toMatchObject({ fixedEarnings: 83871n, net: 83871n });
    const long = { ...fixed, events: { mi: 360, mo: 720, ai: 840, fo: 1440 } };
    expect(calculate(long)).toMatchObject({ net: reference.net, overtime: 0n });
    expect(
      calculate({
        ...fixed,
        events: NO_EVENTS,
        unpaidLeave: true,
        context: { ...context, leave: "full" },
      }),
    ).toMatchObject({ net: reference.net, deductions: 0n, issues: [] });
  });

  it("blocks an unresolved absence and only applies a reviewed custom amount", () => {
    const absence = { ...fixed, events: NO_EVENTS, fixedAbsenceConfirmed: true };
    expect(calculate(absence)).toMatchObject({
      net: 83871n,
      issues: [`${cutover}: review this unauthorized absence before finalizing.`],
    });
    expect(
      calculate({ ...absence, absenceDecision: { status: "deduct", amount: "12500" } }),
    ).toMatchObject({ net: 71371n, unauthorizedDeductions: 12500n, issues: [] });
    expect(
      calculate({ ...absence, absenceDecision: { status: "waive", amount: "0" } }),
    ).toMatchObject({ net: 83871n, unauthorizedDeductions: 0n, issues: [] });
    expect(
      calculate({ ...absence, absenceDecision: { status: "deduct", amount: "90000" } }).issues,
    ).not.toHaveLength(0);
  });

  it("preserves legacy calculations, blocks unconfigured rows and consolidates repeated switches", () => {
    const legacy = { ...day, date: "2026-12-25", salaryEligibility: null };
    expect(calculate(legacy).net).toBe(176000n);
    expect(calculate({ ...day, salaryEligibility: null }).issues[0]).toContain("configure");
    const mixed = calculate(
      legacy,
      fixed,
      { ...day, date: "2026-12-27" },
      { ...fixed, date: "2026-12-28" },
      { ...day, date: "2026-12-29" },
    );
    expect(mixed).toMatchObject({ net: 543742n, fixedEarnings: 167742n, hourlyEarnings: 200000n });
  });

  it("computes the midnight boundary, optional paid and unpaid breaks and 4 AM overtime", () => {
    const night = { start: "20:00", breakStart: "00:00", breakEnd: "01:00", end: "04:00" };
    for (const schedule of [night, { ...night, breakEnd: night.breakStart }]) {
      const attendancePolicy = shiftPolicy(
        { ...shift, nightShift: schedule, nightBreakPaid: true },
        "night",
      );
      const overnight = { mi: 1200, mo: null, ai: null, fo: 1680 };
      const work = {
        ...day,
        date: "2026-12-31",
        shiftType: "night" as const,
        attendancePolicy,
        events: overnight,
      };
      expect(calculate(work).net).toBe(100000n);
      expect(
        calculate({
          ...work,
          events: { ...overnight, fo: 1860 },
          overtimeApproval: { status: "approved", minutes: 180 },
        }).net,
      ).toBe(137500n);
    }
    const unpaid = shiftPolicy({ ...shift, nightShift: night, nightBreakPaid: false }, "night");
    expect(summarizeDay({ mi: 1200, mo: 1440, ai: 1500, fo: 1740 }, unpaid, context)).toMatchObject(
      { regular: 420, overtime: 60 },
    );
  });
});
