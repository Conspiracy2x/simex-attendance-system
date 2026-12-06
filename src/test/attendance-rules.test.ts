import { describe, expect, it } from "vitest";

import { siteOfficePages, type AccessState } from "@/lib/access";
import {
  DEFAULT_POLICY,
  NO_EVENTS,
  currentSession,
  dayContext,
  eligibleFor,
  isCheckedIn,
  minutesOnDate,
  overtimeMinutes,
  rulesForDate,
  summarizeDay,
  toMinutes,
  type DayContext,
  type DayEvents,
  type Policy,
} from "@/lib/attendance-rules";
import { validateImport } from "@/lib/employee-import";
import { checkBoundary, distanceMeters, pointInPolygon } from "@/lib/geo";
import { scaledSize } from "@/lib/photo";

const at = (clock: string) => toMinutes(clock);
const day = (
  mi: string | null,
  mo: string | null,
  ai: string | null,
  fo: string | null,
): DayEvents => ({
  mi: mi ? at(mi) : null,
  mo: mo ? at(mo) : null,
  ai: ai ? at(ai) : null,
  fo: fo ? at(fo) : null,
});
const past: DayContext = { workingDay: true, holiday: false, leave: null, closed: "past" };

describe("overtime", () => {
  it("gives no overtime for checkout at or before 5:30 PM", () => {
    expect(overtimeMinutes(at("17:00"), DEFAULT_POLICY)).toBe(0);
    expect(overtimeMinutes(at("17:30"), DEFAULT_POLICY)).toBe(0);
  });
  it("makes checkout at 5:31 PM overtime eligible", () => {
    expect(overtimeMinutes(at("17:31"), DEFAULT_POLICY)).toBe(1);
    expect(
      summarizeDay(day("07:00", "12:00", "14:00", "17:31"), DEFAULT_POLICY, past).overtimeEligible,
    ).toBe(true);
  });
  it("counts only after 5:30 PM by default", () => {
    expect(overtimeMinutes(at("18:30"), DEFAULT_POLICY)).toBe(60);
  });
  it("counts from 5:00 PM once the threshold is reached with the other method", () => {
    const policy: Policy = { ...DEFAULT_POLICY, overtimeMethod: "from_regular_end" };
    expect(overtimeMinutes(at("18:30"), policy)).toBe(90);
    expect(overtimeMinutes(at("17:30"), policy)).toBe(0);
  });
  it("keeps every actual worked minute whatever the overtime rule", () => {
    const s = summarizeDay(day("07:00", "12:00", "14:00", "18:30"), DEFAULT_POLICY, past);
    expect(s.worked).toBe(300 + 270);
    expect(s.overtime).toBe(60);
    expect(s.regular).toBe(510);
  });
});

describe("day summary", () => {
  it("measures lateness from 7:00 AM and 2:00 PM", () => {
    const s = summarizeDay(day("07:12", "12:00", "14:05", "17:00"), DEFAULT_POLICY, past);
    expect(s.lateMorning).toBe(12);
    expect(s.lateAfternoon).toBe(5);
    expect(s.status).toBe("present");
    expect(s.breakMinutes).toBe(125);
  });
  it("reports early departure before 5:00 PM", () => {
    expect(
      summarizeDay(day("07:00", "12:00", "14:00", "16:20"), DEFAULT_POLICY, past).earlyDeparture,
    ).toBe(40);
  });
  it("marks one finished session as a half day", () => {
    expect(summarizeDay(day("07:00", "12:00", null, null), DEFAULT_POLICY, past).status).toBe(
      "half_day",
    );
  });
  it("never invents a missing checkout", () => {
    const s = summarizeDay(day("07:00", "12:00", "14:00", null), DEFAULT_POLICY, past);
    expect(s.status).toBe("incomplete");
    expect(s.missing).toEqual(["final_out"]);
    expect(s.worked).toBe(300);
  });
  it("is absent only on a working day without leave or holiday", () => {
    expect(summarizeDay(NO_EVENTS, DEFAULT_POLICY, past).status).toBe("absent");
    expect(summarizeDay(NO_EVENTS, DEFAULT_POLICY, { ...past, leave: "full" }).status).toBe(
      "leave",
    );
    expect(
      summarizeDay(NO_EVENTS, DEFAULT_POLICY, { ...past, holiday: true, workingDay: false }).status,
    ).toBe("holiday");
    expect(summarizeDay(NO_EVENTS, DEFAULT_POLICY, { ...past, workingDay: false }).status).toBe(
      "rest_day",
    );
    expect(summarizeDay(NO_EVENTS, DEFAULT_POLICY, { ...past, closed: "open" }).status).toBe(
      "pending",
    );
  });
});

describe("who can be recorded", () => {
  it("lists only checked-in workers for checkout", () => {
    expect(eligibleFor("final_out", day("07:00", "12:00", "14:00", null))).toBe(true);
    expect(eligibleFor("final_out", day("07:00", "12:00", null, null))).toBe(false);
    expect(eligibleFor("final_out", day("07:00", "12:00", "14:00", "17:00"))).toBe(false);
    expect(eligibleFor("morning_out", NO_EVENTS)).toBe(false);
  });
  it("blocks a second check-in for the same event", () => {
    expect(eligibleFor("morning_in", day("07:00", null, null, null))).toBe(false);
    expect(eligibleFor("afternoon_in", day("07:00", "12:00", "14:00", null))).toBe(false);
  });
  it("keeps overtime workers checked in after others leave", () => {
    expect(isCheckedIn(day("07:00", "12:00", "14:00", null))).toBe(true);
    expect(isCheckedIn(day("07:00", "12:00", "14:00", "17:00"))).toBe(false);
  });
  it("follows the default schedule for the current session", () => {
    expect(currentSession(at("06:45"), DEFAULT_POLICY)).toBe("morning_in");
    expect(currentSession(at("12:10"), DEFAULT_POLICY)).toBe("morning_out");
    expect(currentSession(at("13:40"), DEFAULT_POLICY)).toBe("afternoon_in");
    expect(currentSession(at("17:00"), DEFAULT_POLICY)).toBe("final_out");
  });
});

describe("calendar and rule history", () => {
  const base = {
    employeeId: "e1",
    siteId: "s1",
    workingDays: [0, 1, 2, 3, 4, 6],
    today: "2026-12-31",
    nowMinutes: 600,
    policy: DEFAULT_POLICY,
  };
  it("treats Friday as the weekly rest day and honours exceptional working days", () => {
    expect(dayContext({ ...base, date: "2026-12-04", holidays: [], leaves: [] }).workingDay).toBe(
      false,
    );
    expect(
      dayContext({
        ...base,
        date: "2026-12-04",
        holidays: [{ site_id: null, day: "2026-12-04", kind: "working_day" }],
        leaves: [],
      }).workingDay,
    ).toBe(true);
  });
  it("applies company and site holidays and only approved leave", () => {
    expect(
      dayContext({
        ...base,
        date: "2026-12-16",
        holidays: [{ site_id: null, day: "2026-12-16", kind: "holiday" }],
        leaves: [],
      }).holiday,
    ).toBe(true);
    expect(
      dayContext({
        ...base,
        date: "2026-12-16",
        holidays: [{ site_id: "other", day: "2026-12-16", kind: "holiday" }],
        leaves: [],
      }).holiday,
    ).toBe(false);
    const leave = {
      employee_id: "e1",
      start_date: "2026-12-01",
      end_date: "2026-12-02",
      half_day: false,
    };
    expect(
      dayContext({
        ...base,
        date: "2026-12-02",
        holidays: [],
        leaves: [{ ...leave, status: "approved" }],
      }).leave,
    ).toBe("full");
    expect(
      dayContext({
        ...base,
        date: "2026-12-02",
        holidays: [],
        leaves: [{ ...leave, status: "pending" }],
      }).leave,
    ).toBe(null);
  });
  it("uses the rules that were in force on the date", () => {
    const versions = [
      {
        policy: { overtimeMethod: "from_regular_end" },
        working_days: [1],
        effective_from: "2026-06-01",
      },
      { policy: {}, working_days: [0, 1], effective_from: "2026-01-01" },
    ];
    expect(rulesForDate(versions, "2026-03-01").policy.overtimeMethod).toBe("after_threshold");
    expect(rulesForDate(versions, "2026-06-01").policy.overtimeMethod).toBe("from_regular_end");
  });
  it("reads recorded moments in Bangladesh time", () => {
    expect(minutesOnDate(Date.parse("2026-12-06T01:00:00Z") / 1000, "2026-12-06")).toBe(7 * 60);
  });
});

describe("site boundary", () => {
  const site = {
    latitude: 23.8103,
    longitude: 90.4125,
    boundary_type: "circle",
    radius_m: 200,
    polygon: [],
    max_gps_accuracy_m: 100,
  };
  it("accepts a reading inside the circle and rejects one outside", () => {
    expect(checkBoundary(site, 23.811, 90.4125, 20).ok).toBe(true);
    expect(checkBoundary(site, 23.82, 90.4125, 20).inside).toBe(false);
  });
  it("rejects an inaccurate reading", () => {
    expect(checkBoundary(site, 23.811, 90.4125, 250).ok).toBe(false);
    expect(checkBoundary(site, 23.811, 90.4125, null).ok).toBe(false);
  });
  it("checks drawn boundaries", () => {
    const square: [number, number][] = [
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 0],
    ];
    expect(pointInPolygon(0.5, 0.5, square)).toBe(true);
    expect(pointInPolygon(1.5, 0.5, square)).toBe(false);
    expect(
      checkBoundary({ ...site, boundary_type: "polygon", polygon: square }, 0.5, 0.5, 10).ok,
    ).toBe(true);
  });
  it("measures distance in metres", () => {
    expect(Math.round(distanceMeters(0, 0, 0, 1) / 1000)).toBe(111);
  });
});

describe("photographs and imports", () => {
  it("shrinks group photographs to 1600px on the longest side and never enlarges", () => {
    expect(scaledSize(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(scaledSize(640, 480, 1600)).toEqual({ width: 640, height: 480 });
  });
  it("reports duplicates and missing values with line numbers", () => {
    const table = [
      ["Employee ID", "Name", "Employment Type", "Team"],
      ["E1", "Rahim", "daily", "Alpha"],
      ["E1", "Karim", "", ""],
      ["E2", "", "", ""],
      ["E9", "Old", "", ""],
      ["E3", "Selim", "boss", ""],
      ["E4", "Jamal", "", "Nowhere"],
    ];
    const r = validateImport(table, new Set(["e9"]), [{ id: "t1", name: "Alpha" }]);
    expect(r.rows.map((x) => x.employee_code)).toEqual(["E1"]);
    expect(r.rows[0]?.team_id).toBe("t1");
    expect(r.issues.map((x) => x.line)).toEqual([3, 4, 5, 6, 7]);
  });
});

describe("site office pages", () => {
  const person = (role: AccessState["role"], modules: string[]): AccessState => ({
    signedIn: true,
    userId: "u",
    email: "u@x",
    fullName: "U",
    status: "active",
    role,
    modules,
  });
  it("keeps Settings for Developers and Admins", () => {
    expect(siteOfficePages(person("manager", ["site_office"]))).not.toContain("settings");
    expect(siteOfficePages(person("admin", []))).toContain("settings");
  });
  it("shows nothing to a manager without the Site Office module or a suspended account", () => {
    expect(siteOfficePages(person("manager", ["factory"]))).toEqual([]);
    expect(siteOfficePages({ ...person("admin", []), status: "suspended" })).toEqual([]);
  });
});

describe("large workforces", () => {
  it.each([200, 500, 1000])("summarises a month for %i workers quickly", (workers) => {
    const started = performance.now();
    let present = 0;
    for (let w = 0; w < workers; w++)
      for (let d = 0; d < 31; d++)
        if (
          summarizeDay(
            day("07:00", "12:00", "14:00", d % 5 === 0 ? "18:15" : "17:00"),
            DEFAULT_POLICY,
            past,
          ).status === "present"
        )
          present++;
    expect(present).toBe(workers * 31);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
