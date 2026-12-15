import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY, summarizeDay } from "@/lib/attendance-rules";
import { employeeShiftPolicy, FIXED_OVERNIGHT, workPolicyOn } from "@/lib/employee-work-policy";
import {
  calculatePayroll,
  type PayrollDayInput,
  type PayrollPolicy,
  type SalaryVersion,
} from "@/lib/payroll/calculation";

const site = "site";
const date = "2026-12-15";
const context = { workingDay: true, holiday: false, leave: null, closed: "past" as const };
const base = { ...DEFAULT_POLICY, nightBreakPaid: true };
const agreed: SalaryVersion = {
  id: "salary",
  siteId: site,
  effectiveFrom: "2026-12-01",
  category: "worker",
  method: "hourly",
  monthlyBasic: 2400000n,
  monthlyMinutes: 14400,
  salaryDays: 30,
  standardDailyMinutes: 480,
  hourlyRate: 10000n,
  overtimeHourlyRate: 50000n,
  allowances: [],
};
const payroll: PayrollPolicy = {
  versionId: "policy",
  confirmed: true,
  payAdditionalAtRegularRate: true,
  payApprovedLeave: false,
  payHolidays: false,
  overtime: {
    eligibility: "attendance_policy",
    approvalRequired: false,
    rate: { kind: "multiplier", basisPoints: 20000 },
  },
};
const fixed = { method: "fixed", overtime: "manual", night: FIXED_OVERNIGHT } as const;
const recorded = { method: "recorded", overtime: "manual" } as const;
const calculate = (day: PayrollDayInput) =>
  calculatePayroll({
    days: [day],
    versions: [agreed],
    adjustments: [],
    calendarDays: 31,
    policy: payroll,
  });
const night = (checkout: number) => ({ mi: 1200, mo: null, ai: null, fo: 1440 + checkout });

describe("employee working arrangements", () => {
  it("keeps the 4 AM standard and resolves fixed rules only on their effective work dates", () => {
    const index = new Map([
      ["engineer", [{ employeeId: "engineer", effectiveFrom: date, policy: fixed }]],
    ]);
    expect(workPolicyOn(index, "engineer", "2026-12-14")).toBeUndefined();
    expect(workPolicyOn(index, "guard", date)).toBeUndefined();
    expect(workPolicyOn(index, "engineer", date)).toEqual(fixed);
    expect(summarizeDay(night(300), employeeShiftPolicy(base, "night"), context)).toMatchObject({
      regular: 480,
      overtime: 60,
    });
    expect(
      summarizeDay(night(300), employeeShiftPolicy(base, "night", fixed), context),
    ).toMatchObject({
      regular: 540,
      overtime: 0,
      missing: [],
    });
  });

  it("keeps an engineer's agreed regular pay and pays only exceptional minutes approved with a reason", () => {
    const day: PayrollDayInput = {
      date,
      siteId: site,
      context,
      shiftType: "night",
      workPolicy: fixed,
      attendancePolicy: employeeShiftPolicy(base, "night", fixed),
      events: night(300),
    };
    expect(calculate(day).days[0]).toMatchObject({
      regularEarnings: 80000n,
      overtimeEarnings: 0n,
    });
    const extended = { ...day, events: night(360) };
    expect(calculate(extended).days[0]).toMatchObject({
      regularEarnings: 80000n,
      overtimeEarnings: 0n,
    });
    expect(
      calculate({ ...extended, overtimeApproval: { status: "approved", minutes: 60 } }).days[0]
        ?.overtimeEarnings,
    ).toBe(0n);
    expect(
      calculate({
        ...extended,
        overtimeApproval: { status: "approved", minutes: 60, reason: "Exceptional work confirmed" },
      }).days[0],
    ).toMatchObject({ regularEarnings: 80000n, overtimeEarnings: 10000n });
  });

  it("keeps a guard's confirmed split without paying unapproved overtime or assigning a permanent shift", () => {
    for (const shiftType of ["day", "night"] as const) {
      const day: PayrollDayInput = {
        date,
        siteId: site,
        context,
        shiftType,
        workPolicy: recorded,
        attendancePolicy: employeeShiftPolicy(base, shiftType, recorded),
        events: { mi: null, mo: null, ai: null, fo: null },
        historical: {
          regularMinutes: 480,
          additionalMinutes: 90,
          overtimeMinutes: 90,
          status: "present",
          overtimeReviewed: true,
          shiftType,
          source: "excel",
        },
      };
      const pending = calculate(day);
      expect(pending.days[0]).toMatchObject({
        shiftType,
        regularMinutes: 480,
        additionalMinutes: 90,
        overtimeEarnings: 0n,
        regularEarnings: 95000n,
      });
      expect(pending.issues).toContain(`${date}: overtime approval is pending.`);
      expect(
        calculate({
          ...day,
          overtimeApproval: { status: "approved", minutes: 60, reason: "Confirmed exception" },
        }).days[0],
      ).toMatchObject({ regularEarnings: 95000n, overtimeEarnings: 10000n });
    }
  });
});
