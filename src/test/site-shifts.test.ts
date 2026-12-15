import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY, dhakaInstant, minutesOnDate, summarizeDay } from "@/lib/attendance-rules";
import { manualWorkMinutes } from "@/lib/manual-work-minutes";
import { attendanceWorkbook } from "@/lib/monthly-workbooks";
import {
  calculatePayroll,
  type PayrollPolicy,
  type SalaryVersion,
} from "@/lib/payroll/calculation";
import {
  historyMapping,
  readAttendanceDrafts,
  reviewAttendanceDrafts,
} from "@/lib/payroll/historical-workbook";
import { shiftClock, shiftPolicy } from "@/lib/site-shifts";

const context = { workingDay: true, holiday: false, leave: null, closed: "past" as const };
const day = { mi: 420, mo: 720, ai: 840, fo: 1020 };
const night = { mi: 1200, mo: 1440, ai: 1500, fo: 1740 };
const nightPolicy = shiftPolicy(DEFAULT_POLICY, "night");

describe("Site Office shifts", () => {
  it.each([
    [1740, 0],
    [1800, 60],
    [1860, 120],
  ])("classifies overnight checkout at %i", (fo, overtime) => {
    expect(summarizeDay({ ...night, fo }, nightPolicy, context)).toMatchObject({
      regular: 480,
      additional: 0,
      overtime,
      breakMinutes: 60,
      worked: 480 + overtime,
    });
    expect(manualWorkMinutes({ ...night, fo, oi: null, oo: null }, nightPolicy, 60)).toEqual({
      regularMinutes: 480,
      additionalMinutes: 0,
      overtimeMinutes: overtime,
    });
  });

  it("keeps the day schedule and counts worked breaks only under the selected rules", () => {
    expect(summarizeDay(day, DEFAULT_POLICY, context)).toMatchObject({
      regular: 480,
      breakMinutes: 120,
      overtime: 0,
    });
    expect(summarizeDay({ ...day, fo: 1035 }, DEFAULT_POLICY, context).overtime).toBe(0);
    const paidBreak = { ...DEFAULT_POLICY, workedBreakOvertime: true, overtimeThreshold: "17:00" };
    expect(
      summarizeDay({ mi: 420, mo: null, ai: null, fo: 1080 }, paidBreak, context),
    ).toMatchObject({
      regular: 480,
      worked: 660,
      overtime: 180,
      breakMinutes: 0,
    });
  });

  it("keeps the work date at midnight across years without changing the actual checkout instant", () => {
    const moment = dhakaInstant("2027-01-01", "05:00");
    expect(minutesOnDate(Date.parse(moment) / 1000, "2026-12-31")).toBe(1740);
    expect(shiftClock("2027-01-01", 300, nightPolicy, "night")).toEqual({
      date: "2026-12-31",
      minutes: 1740,
    });
    expect(shiftClock("2027-01-01", 1200, nightPolicy, "night")).toEqual({
      date: "2027-01-01",
      minutes: 1200,
    });
  });

  it("proposes Night Shift from remarks, keeps blank breaks, and honors an explicit day selection", () => {
    const grid = [
      [
        "Employee ID",
        "Work Date",
        "Actual start",
        "Actual end",
        "Regular Hours",
        "Overtime Hours",
        "Break (minutes)",
        "Shift Type",
        "Remarks",
      ],
      ["S01", "2026-12-12", "8:00 PM", "7:00 AM", 8, 2, 60, null, "Night Shift"],
      ["S01", "2026-12-13", null, null, 8, null, null, "Day Shift", "Night Shift"],
    ].map((row) => row.map((value) => ({ value })));
    const drafts = readAttendanceDrafts(grid, 1, historyMapping(grid[0]!), "2026-12", "daily", "");
    const [first, second] = reviewAttendanceDrafts(
      drafts,
      [{ id: "id", code: "S01", name: "Worker" }],
      "2026-12",
    );
    expect(first).toMatchObject({
      proposedNight: true,
      overnight: true,
      row: { shiftType: "night", regularMinutes: 480, overtimeMinutes: 120, breakMinutes: 60 },
    });
    expect(second).toMatchObject({
      proposedNight: false,
      row: { shiftType: "day", regularMinutes: 480 },
    });
    expect(second?.row).not.toHaveProperty("breakMinutes");
  });

  it("pays the same basic hourly rate and pays approved night overtime at 1x", () => {
    const policy: PayrollPolicy = {
      versionId: "policy",
      confirmed: true,
      payAdditionalAtRegularRate: true,
      payApprovedLeave: false,
      payHolidays: false,
      overtime: {
        eligibility: "attendance_policy",
        approvalRequired: true,
        rate: { kind: "multiplier", basisPoints: 20_000 },
      },
    };
    const version: SalaryVersion = {
      id: "salary",
      effectiveFrom: "2026-12-01",
      category: "worker",
      method: "hourly",
      monthlyBasic: 2_400_000n,
      monthlyMinutes: 14_400,
      salaryDays: 30,
      standardDailyMinutes: 480,
      hourlyRate: 10_000n,
      overtimeHourlyRate: 25_000n,
      allowances: [],
    };
    const result = calculatePayroll({
      versions: [version],
      policy,
      calendarDays: 31,
      adjustments: [],
      days: [
        {
          date: "2026-12-11",
          shiftType: "day",
          context,
          attendancePolicy: DEFAULT_POLICY,
          events: day,
        },
        {
          date: "2026-12-12",
          shiftType: "night",
          context,
          attendancePolicy: nightPolicy,
          events: { ...night, fo: 1860 },
          overtimeApproval: { status: "approved", minutes: 120 },
        },
        {
          date: "2026-12-13",
          shiftType: "night",
          context,
          attendancePolicy: nightPolicy,
          events: { ...night, fo: 1800 },
        },
      ],
    });
    expect(result.days.map((entry) => [entry.regularEarnings, entry.overtimeEarnings])).toEqual([
      [80_000n, 0n],
      [80_000n, 20_000n],
      [80_000n, 0n],
    ]);
    const configuredDay = calculatePayroll({
      versions: [version],
      policy,
      calendarDays: 31,
      adjustments: [],
      days: [
        {
          date: "2026-12-11",
          shiftType: "day",
          context,
          attendancePolicy: {
            ...DEFAULT_POLICY,
            normalRateOvertime: true,
            overtimeThreshold: "17:00",
          },
          events: { ...day, fo: 1140 },
          overtimeApproval: { status: "approved", minutes: 120 },
        },
      ],
    });
    expect(configuredDay.days[0]).toMatchObject({
      regularEarnings: 80_000n,
      overtimeEarnings: 20_000n,
      net: 100_000n,
    });
    expect(result.issues).toContain("2026-12-13: overtime approval is pending.");
  });

  it("exports shift labels per worked date and leaves missing dates blank", () => {
    const report = attendanceWorkbook({ name: "Site" }, "2026-12", "2026-12-14", [
      {
        code: "S01",
        name: "Worker",
        days: [
          {
            date: "2026-12-01",
            regular: 480,
            additional: 0,
            overtime: 0,
            status: "present",
            shiftType: "day",
          },
          {
            date: "2026-12-02",
            regular: 480,
            additional: 0,
            overtime: 120,
            status: "present",
            shiftType: "night",
          },
        ],
      },
    ]);
    expect(report.headers.at(-1)).toBe("Shift Type by work day");
    expect(report.rows[0]?.at(-1)).toBe("01 Day Shift, 02 Night Shift");
    expect(report.rows[0]?.slice(5, 8)).toEqual([480, 600, null]);
    expect(report.totals.slice(5, 8)).toEqual([480, 600, null]);
  });
});
