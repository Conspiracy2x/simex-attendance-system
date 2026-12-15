import { dayFacts, hasShiftActivity } from "@/lib/day-breakdown";
import { summarize } from "@/lib/site-office";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_POLICY,
  NO_EVENTS,
  dhakaNow,
  dhakaInstant,
  minutesOnDate,
  summarizeDay,
} from "@/lib/attendance-rules";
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
import { detectRecordedShift, shiftClock, shiftPolicy, suggestLiveShift } from "@/lib/site-shifts";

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
    const unrecorded = calculatePayroll({
      versions: [{ ...version, method: "monthly" }],
      policy,
      calendarDays: 31,
      adjustments: [],
      days: [
        {
          date: "2026-12-14",
          context,
          attendancePolicy: DEFAULT_POLICY,
          events: NO_EVENTS,
          absenceConfirmed: false,
        },
        {
          date: "2026-12-15",
          context,
          attendancePolicy: DEFAULT_POLICY,
          events: NO_EVENTS,
          absenceConfirmed: true,
        },
      ],
    });
    expect(unrecorded.days[0]).toMatchObject({
      status: "pending",
      absenceDeduction: 0n,
      overtimeEarnings: 0n,
    });
    expect(unrecorded.days[0]).not.toHaveProperty("shiftType");
    expect(unrecorded.days[1]?.absenceDeduction).toBeGreaterThan(0n);
    const overlap = calculatePayroll({
      versions: [version],
      policy,
      calendarDays: 31,
      adjustments: [],
      days: [
        {
          date: "2026-12-30",
          shiftType: "night",
          context,
          attendancePolicy: nightPolicy,
          events: { ...night, fo: 1920 },
          overtimeApproval: { status: "approved", minutes: 180 },
          absenceConfirmed: false,
        },
        {
          date: "2026-12-31",
          shiftType: "day",
          context,
          attendancePolicy: DEFAULT_POLICY,
          events: day,
          absenceConfirmed: false,
        },
      ],
    });
    expect(overlap.days).toHaveLength(1);
    expect(overlap.issues).toContain(
      "2026-12-31: recorded hours overlap the previous work date. Review both shifts.",
    );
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

describe("dynamic shift evidence", () => {
  it("keeps unrecorded workers outside Day and Night totals and does not mark them absent", () => {
    const date = "2026-12-12";
    const missing = summarize(
      "unrecorded",
      "site",
      date,
      new Map(),
      { versions: [], holidays: [], leaves: [] },
      dhakaNow(new Date("2026-12-14T16:00:00+06:00")),
    );
    expect(missing).toMatchObject({ status: "pending", worked: 0, overtime: 0 });
    expect(dayFacts(missing, DEFAULT_POLICY, null)).toMatchObject({ waiting: false, missing: [] });
    expect(hasShiftActivity(missing, "night")).toBe(false);
    const actualDay = { ...missing, shiftType: "day" as const, events: day };
    const actualNight = { ...missing, shiftType: "night" as const, events: night };
    expect(hasShiftActivity(actualDay, "day")).toBe(true);
    expect(hasShiftActivity(actualDay, "night")).toBe(false);
    expect(hasShiftActivity(actualNight, "night")).toBe(true);
    expect(hasShiftActivity(actualNight, "day")).toBe(false);
  });

  it("suggests a live shift from the location's effective clock and leaves the decision overridable", () => {
    expect(suggestLiveShift(1320, DEFAULT_POLICY, DEFAULT_POLICY)).toBe("night");
    expect(suggestLiveShift(300, DEFAULT_POLICY, DEFAULT_POLICY)).toBe("night");
    expect(suggestLiveShift(420, DEFAULT_POLICY, DEFAULT_POLICY)).toBe("day");
    const later = {
      ...DEFAULT_POLICY,
      nightShift: { start: "22:00", breakStart: "00:00", breakEnd: "01:00", end: "05:00" },
    };
    expect(suggestLiveShift(1200, later, DEFAULT_POLICY)).toBe("day");
  });

  it("detects mixed workbook rows without treating hours or erroneous AM times as evidence", () => {
    expect(detectRecordedShift(DEFAULT_POLICY, day)).toEqual({ shift: "day" });
    const clockNight = { mi: 1200, mo: 0, ai: 60, fo: 300 };
    expect(detectRecordedShift(DEFAULT_POLICY, clockNight)).toEqual({ shift: "night" });
    expect(
      detectRecordedShift(DEFAULT_POLICY, { ...NO_EVENTS, mi: 480, mo: 300 }, undefined, true),
    ).toMatchObject({ issue: expect.stringContaining("conflicts") });
    expect(detectRecordedShift(DEFAULT_POLICY, null)).toMatchObject({
      issue: expect.stringContaining("Choose"),
    });
    expect(detectRecordedShift(DEFAULT_POLICY, day, "day", true)).toEqual({ shift: "day" });
    expect(detectRecordedShift(DEFAULT_POLICY, day, "night")).toMatchObject({
      issue: expect.stringContaining("selected shift"),
    });

    const grid = [
      [
        "Employee ID",
        "Work Date",
        "Actual start",
        "Actual end",
        "Regular Hours",
        "Break (minutes)",
      ],
      ["001", "2026-12-12", "7:00 AM", "5:00 PM", 8, 120],
      ["001", "2026-12-13", "8:00 PM", "5:00 AM", 8, 60],
      ["002", "2026-12-13", null, null, 8, null],
    ].map((row) => row.map((value) => ({ value })));
    const roster = [
      { id: "id1", code: "001", name: "A" },
      { id: "id2", code: "002", name: "B" },
    ];
    const drafts = readAttendanceDrafts(grid, 1, historyMapping(grid[0]!), "2026-12", "daily", "");
    const rows = reviewAttendanceDrafts(drafts, roster, "2026-12", "2026-12-15", "use_hours");
    expect(rows.map((item) => item.row?.shiftType)).toEqual(["day", "night", undefined]);
    expect(rows[2]?.issues[0]).toMatch(/Choose Day Shift or Night Shift/);
  });
});

describe("effective-dated paid breaks", () => {
  const paidNight = { ...DEFAULT_POLICY, nightBreakPaid: true };
  const paidPolicy = shiftPolicy(paidNight, "night");
  it.each([
    [240, 0],
    [300, 60],
    [360, 120],
    [420, 180],
  ])(
    "counts the paid break and starts overtime at 4 AM for a %i-minute checkout",
    (morningCheckout, overtime) => {
      const punches = { mi: 1200, mo: null, ai: null, fo: 1440 + morningCheckout };
      expect(summarizeDay(punches, paidPolicy, context)).toMatchObject({
        status: "present",
        regular: 480,
        worked: 480 + overtime,
        overtime,
        missing: [],
        breakMinutes: null,
      });
      expect(manualWorkMinutes({ ...punches, oi: null, oo: null }, paidPolicy)).toEqual({
        regularMinutes: 480,
        additionalMinutes: 0,
        overtimeMinutes: overtime,
      });
    },
  );

  it("credits a punched paid break once and keeps the Day Shift policy independent", () => {
    const split = { mi: 1200, mo: 1440, ai: 1500, fo: 1680, oi: null, oo: null };
    expect(manualWorkMinutes(split, paidPolicy, 60)?.regularMinutes).toBe(480);
    expect(summarizeDay(split, paidPolicy, context)).toMatchObject({
      regular: 480,
      overtime: 0,
      breakMinutes: 60,
    });
    expect(shiftPolicy(paidNight, "day").breakPaid).toBeUndefined();
    expect(summarizeDay(day, shiftPolicy(paidNight, "day"), context).regular).toBe(480);
    expect(
      summarizeDay(day, shiftPolicy({ ...paidNight, dayBreakPaid: true }, "day"), context).regular,
    ).toBe(600);
    expect(summarizeDay(night, nightPolicy, context)).toMatchObject({ regular: 480, overtime: 0 });
    expect(summarizeDay({ ...split, fo: 1740 }, paidPolicy, context).overtime).toBe(60);
  });

  it("imports two-punch workbooks and keeps the 4 AM boundary and hourly rate in payroll", () => {
    const grid = [
      ["Employee ID", "Work Date", "Actual start", "Actual end", "Regular Hours", "Overtime Hours"],
      ["001", "2026-12-12", "8:00 PM", "4:00 AM", 8, 0],
      ["001", "2026-12-13", "8:00 PM", "7:00 AM", 8, 3],
    ].map((row) => row.map((value) => ({ value })));
    const drafts = readAttendanceDrafts(grid, 1, historyMapping(grid[0]!), "2026-12", "daily", "");
    const rows = reviewAttendanceDrafts(
      drafts,
      [{ id: "id", code: "001", name: "Worker" }],
      "2026-12",
      "2026-12-15",
      "use_hours",
      () => paidNight,
    );
    expect(
      rows.map(({ issues, row }) => ({
        issues,
        shift: row?.shiftType,
        regular: row?.regularMinutes,
        overtime: row?.overtimeMinutes,
      })),
    ).toEqual([
      { issues: [], shift: "night", regular: 480, overtime: 0 },
      { issues: [], shift: "night", regular: 480, overtime: 180 },
    ]);
    expect(rows[0]?.row).not.toHaveProperty("breakMinutes");
    const result = calculatePayroll({
      calendarDays: 31,
      adjustments: [],
      versions: [
        {
          id: "test",
          category: "worker",
          effectiveFrom: "2026-12-01",
          method: "hourly",
          monthlyBasic: 2_400_000n,
          monthlyMinutes: 14_400,
          salaryDays: 30,
          standardDailyMinutes: 480,
          hourlyRate: 10_000n,
          overtimeHourlyRate: 50_000n,
          allowances: [],
        },
      ],
      policy: {
        versionId: "policy",
        confirmed: true,
        overtime: {
          eligibility: "attendance_policy",
          approvalRequired: true,
          rate: { kind: "multiplier", basisPoints: 20_000 },
        },
        payAdditionalAtRegularRate: false,
        payApprovedLeave: false,
        payHolidays: false,
      },
      days: [
        {
          date: "2026-12-13",
          shiftType: "night",
          attendancePolicy: paidPolicy,
          context,
          events: { mi: 1200, mo: null, ai: null, fo: 1860 },
          overtimeApproval: { status: "approved", minutes: 180 },
        },
      ],
    });
    expect(result.issues).toEqual([]);
    expect(result.days[0]).toMatchObject({ regularEarnings: 80_000n, overtimeEarnings: 30_000n });
  });
});

describe("extended Day Shift import validation", () => {
  const roster = [{ id: "person", code: "TEST", name: "Synthetic employee" }];
  const keys = [
    "Employee ID",
    "Work Date",
    "Shift Type",
    "First Shift In",
    "First Shift Out",
    "Second Shift In",
    "Second Shift Out",
    "Regular Hours",
    "Additional Hours",
    "Overtime Hours",
    "Total Hours",
  ];
  const cell = (rows: (string | number | null)[][]) =>
    rows.map((row) => row.map((value) => ({ value })));
  function draftRows(keyRow: string[], row: (string | number | null)[]) {
    const grid = cell([keyRow, row]);
    return readAttendanceDrafts(grid, 1, historyMapping(grid[0]!), "2026-12", "daily", "");
  }
  it("keeps 7 AM–midnight on Dec 12 as Day Shift with 8 regular and 7 overtime hours", () => {
    const drafts = draftRows(keys, [
      "TEST",
      "2026-12-12",
      "",
      "7:00 AM",
      "12:00 PM",
      "2:00 PM",
      "12:00 AM",
      8,
      0,
      7,
      15,
    ]);
    const [row] = reviewAttendanceDrafts(drafts, roster, "2026-12", "2026-12-15", "use_hours");
    expect(row).toMatchObject({
      issues: [],
      overnight: true,
      shiftType: "day",
      breakSuggestion: 120,
    });
    expect(row?.row).toMatchObject({
      date: "2026-12-12",
      shiftType: "day",
      regularMinutes: 480,
      overtimeMinutes: 420,
      totalMinutes: 900,
      punches: { mi: 420, mo: 720, ai: 840, fo: 0 },
    });
  });

  it("suggests a 120-minute break without inserting it and clears the mismatch after confirmation", () => {
    const headers = [
      "Employee ID",
      "Work Date",
      "Shift Type",
      "Actual start",
      "Actual end",
      "Total Hours",
    ];
    const drafts = draftRows(headers, ["TEST", "2026-12-12", "Day", "7:00 AM", "12:00 AM", 15]);
    const [before] = reviewAttendanceDrafts(drafts, roster, "2026-12", "2026-12-15", "use_hours");
    expect(before).toMatchObject({ breakSuggestion: 120, row: null });
    const [after] = reviewAttendanceDrafts(
      [{ ...drafts[0]!, breaks: "120", exception: "Reviewed the time sheet" }],
      roster,
      "2026-12",
      "2026-12-15",
      "use_hours",
    );
    expect(after).toMatchObject({ issues: [], row: { shiftType: "day", breakMinutes: 120 } });
    const [zero] = reviewAttendanceDrafts(
      draftRows(headers, ["TEST", "2026-12-12", "Day", "7:00 AM", "5:00 PM", 10]),
      roster,
      "2026-12",
      "2026-12-15",
      "use_hours",
    );
    expect(zero?.breakSuggestion).toBe(0);
    const [paid] = reviewAttendanceDrafts(
      draftRows(headers, ["TEST", "2026-12-12", "Night", "8:00 PM", "4:00 AM", 8]),
      roster,
      "2026-12",
      "2026-12-15",
      "use_hours",
      () => ({ ...DEFAULT_POLICY, nightBreakPaid: true }),
    );
    expect(paid).toMatchObject({ breakSuggestion: null, issues: [] });
    expect(paid?.row).not.toHaveProperty("breakMinutes");
  });
});
