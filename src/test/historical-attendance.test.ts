import { describe, expect, it } from "vitest";

import { DEFAULT_POLICY, NO_EVENTS } from "@/lib/attendance-rules";
import { calculatePayroll, type PayrollPolicy } from "@/lib/payroll/calculation";
import {
  detectHistoryLayout,
  historyDate,
  historyMapping,
  readAttendanceDrafts,
  reviewAttendanceDrafts,
} from "@/lib/payroll/historical-workbook";

const roster = [{ id: "a", code: "E-01", name: "Example Worker" }];
const cells = (grid: (string | number | null)[][]) =>
  grid.map((row) => row.map((value) => ({ value })));

describe("historical attendance preview", () => {
  it("expands Sylhet-style dates, skips blanks and keeps payable totals comparison-only", () => {
    const grid = cells([
      ["Attendance report"],
      ["Name", 46_174, "2026-06-02", "2026-07-01", "Net Payable Salary", "Employee ID"],
      ["Example Worker", 9.5, null, 12, 1250.55555, "E-01"],
    ]);
    expect(historyDate("46174")).toBe("2026-06-01");
    expect(detectHistoryLayout(grid, "2026-06")).toMatchObject({ header: 2, layout: "matrix" });
    const drafts = readAttendanceDrafts(
      grid,
      2,
      historyMapping(grid[1]!),
      "2026-06",
      "matrix",
      "8",
    );
    expect(drafts).toHaveLength(1);
    expect(reviewAttendanceDrafts(drafts, roster, "2026-06")[0]?.row).toEqual({
      employeeId: "a",
      date: "2026-06-01",
      regularMinutes: 480,
      additionalMinutes: 90,
      overtimeMinutes: 0,
      status: "present",
      reference: "125056",
    });
  });

  it("checks dates, duration and ambiguous or mismatched identities", () => {
    const grid = cells([
      [
        "Employee Name",
        "Employee ID",
        "Date",
        "Regular Hours",
        "Additional Hours",
        "Overtime Hours",
        "Attendance Status",
      ],
      ["Example Worker", "TYPO", "2026-06-01", "8:30", null, null, null],
      ["Example Worker", null, "2026-06-31", "23", "2", null, null],
      ["Example Worker", null, "2026-06-04", null, null, null, "H"],
      ["Example Worker", null, "2026-06-05", null, null, null, "A"],
    ]);
    const drafts = readAttendanceDrafts(grid, 1, historyMapping(grid[0]!), "2026-06", "daily", "");
    const result = reviewAttendanceDrafts(drafts, roster, "2026-06");
    expect(result.map(({ row }) => !!row)).toEqual([false, false, false, true]);
    expect(result[1]?.issues).toHaveLength(2);
    expect(
      reviewAttendanceDrafts(drafts, [...roster, { ...roster[0]!, id: "b" }], "2026-06")[3]?.person,
    ).toBeUndefined();
  });
  it("accepts completed dates and flags today and future dates using the supplied Bangladesh date", () => {
    const grid = cells([
      ["Employee ID", "Date", "Regular Hours"],
      ["E-01", "2026-12-01", 8],
      ["E-01", "2026-12-11", 8],
      ["E-01", "2026-12-12", 8],
      ["E-01", "2026-12-13", 8],
    ]);
    const drafts = readAttendanceDrafts(grid, 1, historyMapping(grid[0]!), "2026-12", "daily", "");
    const rows = reviewAttendanceDrafts(drafts, roster, "2026-12", "2026-12-12");
    expect(rows.slice(0, 2).map(({ row }) => row?.date)).toEqual(["2026-12-01", "2026-12-11"]);
    for (const invalid of rows.slice(2)) {
      expect(invalid.row).toBeNull();
      expect(invalid.issues).toEqual(["Import only completed dates before today in Bangladesh."]);
    }
  });

  it("accepts times alone, matching mixed rows and overnight hours, and flags conflicts", () => {
    const grid = cells([
      [
        "Employee ID",
        "Date",
        "First Shift In",
        "First Shift Out",
        "Second Shift In",
        "Second Shift Out",
        "Regular Hours",
        "Remarks",
        "Break (minutes)",
        "Overtime Hours",
        "Total Working Hours",
      ],
      ["E-01", "2026-06-01", 7 / 24, "12:00 PM", "2:00 PM", "5:00 PM", null, "Paper register"],
      ["E-01", "2026-06-02", "7:00 AM", "12:00 PM", null, null, 5, null],
      ["E-01", "2026-06-03", "9:00 PM", "5:00 AM", null, null, 5, null, 60, 2, 7],
      ["E-01", "2026-06-04", "9:00 PM", "5:00 AM", null, null, 5, null, 60, 3, 8],
      ["E-01", "2026-06-05", "7:00 AM", "12:00 PM", "2:00 PM", "5:00 PM", 8, null, 120],
      ["E-01", "2026-06-06", "10:00 PM", "2:00 AM", "1:00 AM", "3:00 AM", null],
    ]);
    const drafts = readAttendanceDrafts(grid, 1, historyMapping(grid[0]!), "2026-06", "daily", "");
    const rows = reviewAttendanceDrafts(drafts, roster, "2026-06");
    expect(rows[0]?.row).toMatchObject({
      regularMinutes: null,
      additionalMinutes: null,
      overtimeMinutes: null,
      punches: { mi: 420, mo: 720, ai: 840, fo: 1020 },
      remarks: "Paper register",
    });
    expect(rows[1]?.row).toMatchObject({ regularMinutes: 300, overtimeMinutes: null });
    expect(rows[2]).toMatchObject({
      overnight: true,
      draft: { additional: "" },
      row: { regularMinutes: 300, additionalMinutes: null, overtimeMinutes: 120, breakMinutes: 60 },
    });
    expect(rows[3]?.issues[0]).toMatch(/do not match/);
    expect(rows[4]?.row).toMatchObject({ regularMinutes: 480, breakMinutes: 120 });
    expect(rows[5]?.issues[0]).toMatch(/complete shift pairs/);
  });
});

describe("payroll with historical duration evidence", () => {
  const policy: PayrollPolicy = {
    versionId: "confirmed",
    confirmed: true,
    overtime: {
      eligibility: "approved_minutes",
      approvalRequired: true,
      rate: { kind: "multiplier", basisPoints: 20_000 },
    },
    payAdditionalAtRegularRate: true,
    payApprovedLeave: false,
    payHolidays: false,
  };
  function calculate(reviewed: boolean, workbook = false) {
    return calculatePayroll({
      policy,
      calendarDays: 30,
      adjustments: [],
      versions: [
        {
          id: "v",
          effectiveFrom: "2026-06-01",
          category: "worker",
          method: "hourly",
          monthlyBasic: 2_400_000n,
          monthlyMinutes: 14_400,
          salaryDays: 30,
          standardDailyMinutes: 480,
          allowances: [],
        },
      ],
      days: [
        {
          date: "2026-06-01",
          events: workbook ? { mi: 1260, mo: 480, ai: null, fo: null } : NO_EVENTS,
          attendancePolicy: DEFAULT_POLICY,
          context: { holiday: false, workingDay: true, leave: null, closed: "past" },
          historical: {
            regularMinutes: 480,
            additionalMinutes: 60,
            overtimeMinutes: 60,
            status: "present",
            overtimeReviewed: reviewed,
            ...(workbook
              ? { punches: { mi: 1260, mo: 480, ai: null, fo: null, workbookValidated: true } }
              : {}),
          },
        },
      ],
    });
  }

  it("uses separate reviewed work durations without inventing punch times", () => {
    const result = calculate(true);
    expect(result.days[0]).toMatchObject({
      attendanceSource: "historical",
      actualMinutes: 600,
      regularMinutes: 480,
      payableOvertimeMinutes: 60,
    });
    expect(result.regular).toBe(90_000n);
    expect(result.overtime).toBe(20_000n);
    expect(result.issues).toEqual([]);
  });

  it("uses validated overnight work durations for payroll and keeps the overtime approval rule", () => {
    const result = calculate(true, true);
    expect(result.days[0]).toMatchObject({
      actualMinutes: 600,
      regularMinutes: 480,
      payableOvertimeMinutes: 60,
    });
    expect(result.issues).toEqual([]);
    expect(calculate(false, true).overtime).toBe(0n);
  });

  it("keeps unapproved overtime subject to the regular payroll policy", () => {
    const result = calculate(false);
    expect(result.overtime).toBe(0n);
    expect(result.issues).toContain("2026-06-01: overtime approval is pending.");
  });
});

it("accepts seven actual hours and eight payable hours only for a configured fixed monthly arrangement", () => {
  const grid = cells([
    [
      "Employee ID",
      "Date",
      "Shift Type",
      "Morning In",
      "Final Out",
      "Regular Hours",
      "Overtime Hours",
      "Attendance Status",
    ],
    ["E-01", "2026-12-12", "Day Shift", "2:00 PM", "9:00 PM", 8, 0, "Present"],
    ["E-01", "2026-12-13", null, "2:00 PM", null, 8, 0, "Present"],
    ["E-01", "2026-12-14", null, null, null, 8, 0, "Present"],
  ]);
  const drafts = readAttendanceDrafts(grid, 1, historyMapping(grid[0]!), "2026-12", "daily", "");
  const standard = reviewAttendanceDrafts(drafts, roster, "2026-12", "2026-12-19", "use_hours");
  expect(standard.every((entry) => entry.row === null)).toBe(true);
  const fixed = reviewAttendanceDrafts(
    drafts,
    roster,
    "2026-12",
    "2026-12-19",
    "use_hours",
    () => DEFAULT_POLICY,
    () => ({ method: "fixed_pay", overtime: "manual" }),
  );
  expect(fixed.map(({ fixedPay, issues }) => [fixedPay, issues])).toEqual([
    [{ actualMinutes: 420, payableMinutes: 480 }, []],
    [{ actualMinutes: null, payableMinutes: 480 }, []],
    [{ actualMinutes: null, payableMinutes: 480 }, []],
  ]);
  expect(fixed[0]?.row?.punches).toEqual({ mi: 840, mo: null, ai: null, fo: 1260 });
  expect(fixed[1]?.row?.punches).toEqual({ mi: 840, mo: null, ai: null, fo: null });
  expect(fixed[2]?.row?.punches).toBeUndefined();
});
