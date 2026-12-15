import { describe, expect, it } from "vitest";
import {
  officeTimePreview,
  officeWorkbookHeaders,
  reviewOfficeWorkbook,
  type OfficePerson,
  type OfficeSchedule,
} from "@/lib/head-office";

const schedule: OfficeSchedule = {
  start: 540,
  end: 1080,
  breakMinutes: 60,
  graceMinutes: 5,
  days: [1, 2, 3, 4, 5],
  overtimeAfter: 1110,
  overtimeBasis: "threshold",
};
const worker: OfficePerson = {
  id: "office-A",
  name: "Test worker",
  code: "001",
  teamId: null,
  attendance: null,
};
const today = { date: "2026-12-13", minutes: 600 };

describe("Head Office import by attendance date", () => {
  it("uses each date's effective schedule and roster and treats duplicates as employee-days", () => {
    const contexts = new Map([
      ["2026-12-01", { roster: [worker], schedule }],
      ["2026-12-02", { roster: [worker], schedule: { ...schedule, breakMinutes: 30 } }],
      ["2026-12-03", { roster: [], schedule }],
      ["2026-12-04", { roster: [worker], schedule: null }],
    ]);
    const row = (date: string, out = "6:00 PM") => [
      "001",
      date,
      "present",
      "9:00 AM",
      out,
      "",
      "Reviewed office log",
    ];
    const rows = reviewOfficeWorkbook(
      [
        officeWorkbookHeaders,
        row("2026-12-01"),
        row("2026-12-02", "9:45 AM"),
        row("2026-12-02"),
        row("2026-12-03"),
        row("2026-12-04"),
        row("2026-12-14"),
        row("2026-11-30"),
      ],
      "2026-12-01",
      [worker],
      today,
      60,
      contexts,
    );
    expect(rows.map(({ entry }) => !!entry)).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(rows[2]?.duplicate).toBe(true);
    expect(rows[3]?.issue).toMatch(/assigned to Head Office/);
    expect(rows[4]?.issue).toMatch(/office schedule/);
    expect(rows[5]?.issue).toMatch(/selected month/);
    expect(rows[0]?.entry).toMatchObject({
      employeeId: "office-A",
      checkIn: 540,
      source: "excel",
      expectedAt: null,
    });
  });

  it("allows an included copy when another workbook row was excluded, while protecting saved attendance", () => {
    const date = "2026-12-01";
    const record = ["001", date, "present", "9:00 AM", "6:00 PM", 60, "Reviewed office log"];
    const workbook = [officeWorkbookHeaders, record, record];
    const excluded = new Set([2]);
    const review = reviewOfficeWorkbook(workbook, date, [worker], today, 60, undefined, excluded);
    expect(review[1]?.entry?.employeeId).toBe(worker.id);
    const stored: OfficePerson = {
      ...worker,
      attendance: {
        status: "present",
        source: "head_office_excel",
        remarks: "Previously saved",
        office: {
          checkIn: 540,
          checkout: 1080,
          breakMinutes: 60,
          lateMinutes: 0,
          earlyMinutes: 0,
          updatedAt: date,
        },
        regular: 480,
        additional: 0,
        overtime: 0,
        updatedAt: date,
      },
    };
    const protectedRows = reviewOfficeWorkbook(
      workbook,
      date,
      [stored],
      today,
      60,
      undefined,
      excluded,
    );
    expect(protectedRows.every(({ duplicate, entry }) => duplicate && entry === null)).toBe(true);
  });

  it("keeps single-day imports and derives the office preview without site shifts", () => {
    const rows = reviewOfficeWorkbook(
      [
        officeWorkbookHeaders,
        [
          "001",
          new Date("2026-12-01T00:00:00Z"),
          "present",
          "9:10 AM",
          "7:00 PM",
          60,
          "Reviewed office log",
        ],
      ],
      "2026-12-01",
      [worker],
      today,
      schedule.breakMinutes,
    );
    expect(officeTimePreview(rows[0]!.entry!, schedule)).toEqual({
      worked: 530,
      regular: 470,
      additional: 30,
      overtime: 30,
      late: 5,
      early: 0,
    });
  });
});
