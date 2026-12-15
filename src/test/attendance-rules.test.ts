import { describe, expect, it } from "vitest";

import { siteOfficePages, type AccessState } from "@/lib/access";
import {
  DEFAULT_POLICY,
  NO_EVENTS,
  clockTo12Hour,
  currentSession,
  dayContext,
  eligibleFor,
  formatClock,
  formatInstant,
  isCheckedIn,
  minutesOnDate,
  missingSoFar,
  overtimeMinutes,
  rulesForDate,
  sessionInfo,
  summarizeDay,
  toMinutes,
  type DayContext,
  type DayEvents,
  type Policy,
} from "@/lib/attendance-rules";
import { dayFacts, matchesFilter } from "@/lib/day-breakdown";
import { readImportDrafts, validateImport } from "@/lib/employee-import";
import {
  GPS_FRESH_MS,
  checkBoundary,
  distanceMeters,
  locationVerdict,
  parseCoordinates,
  pointInPolygon,
} from "@/lib/geo";
import { ineligibleReason, punctuality } from "@/lib/attendance-rules";
import { nextQuality, scaledSize } from "@/lib/photo";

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
    const r = validateImport(readImportDrafts(table), new Set(["e9"]), [
      { id: "t1", name: "Alpha" },
    ]);
    expect(r.newEmployees.map((x) => x.employee?.employee_code)).toEqual(["E1", "E4"]);
    expect(r.newEmployees[0]?.employee?.team_id).toBe("t1");
    expect(r.entries.filter((x) => x.status === "invalid").map((x) => x.line)).toEqual([3, 4, 6]);
    expect(r.existingCount).toBe(1);
    expect([...r.missingTeams.values()]).toEqual(["Nowhere"]);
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
    expect(siteOfficePages(person("admin", ["site_office"]))).toContain("settings");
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

describe("12-hour clock", () => {
  it("shows every time of day with AM or PM", () => {
    expect(formatClock(at("06:30"))).toBe("6:30 AM");
    expect(formatClock(at("12:00"))).toBe("12:00 PM");
    expect(formatClock(at("13:30"))).toBe("1:30 PM");
    expect(formatClock(at("17:31"))).toBe("5:31 PM");
    expect(formatClock(0)).toBe("12:00 AM");
    expect(formatClock(null)).toBe("—");
  });
  it("shows a recorded moment in Bangladesh time", () => {
    expect(formatInstant("2026-12-07T01:05:00Z")).toBe("7:05 AM");
    expect(formatInstant("2026-12-07T11:31:00Z", true)).toBe("7 Dec 2026, 5:31 PM");
  });
  it("rewrites 24-hour times inside a message", () => {
    expect(clockTo12Hour("This check-in opens at 06:30.")).toBe("This check-in opens at 6:30 AM.");
  });
});

describe("automatic session", () => {
  const sessionAt = (clock: string) => sessionInfo(at(clock), DEFAULT_POLICY);
  it("follows the default schedule through the day", () => {
    expect(sessionAt("06:30").event).toBe("morning_in");
    expect(sessionAt("11:59").event).toBe("morning_in");
    expect(sessionAt("12:00").event).toBe("morning_out");
    expect(sessionAt("13:29").event).toBe("morning_out");
    expect(sessionAt("13:30").event).toBe("afternoon_in");
    expect(sessionAt("16:59").event).toBe("afternoon_in");
    expect(sessionAt("17:00").event).toBe("final_out");
  });
  it("keeps morning check-in closed until 6:30 AM", () => {
    expect(sessionAt("06:29").opens).toBe(at("06:30"));
    expect(sessionAt("06:30").opens).toBeNull();
  });
  it("names the next session and when it starts", () => {
    expect(sessionAt("07:10").next).toEqual({
      label: "Morning check-out",
      at: at("12:00"),
      tomorrow: false,
    });
    expect(sessionAt("12:30").next.at).toBe(at("13:30"));
    expect(sessionAt("14:00").next.at).toBe(at("17:00"));
    expect(sessionAt("17:10").next).toEqual({
      label: "Overtime eligibility",
      at: at("17:31"),
      tomorrow: false,
    });
    expect(sessionAt("17:31").next.tomorrow).toBe(true);
  });
  it("shows the working hours in 12-hour time", () => {
    expect(sessionAt("08:00").hours).toBe("7:00 AM – 12:00 PM and 2:00 PM – 5:00 PM");
  });
  it("uses the site's own schedule", () => {
    const policy: Policy = { ...DEFAULT_POLICY, morningEnd: "12:30", regularEnd: "16:00" };
    expect(sessionInfo(at("12:10"), policy).event).toBe("morning_in");
    expect(sessionInfo(at("16:00"), policy).event).toBe("final_out");
  });
});

describe("daily breakdown", () => {
  const open: DayContext = { workingDay: true, holiday: false, leave: null, closed: "open" };
  const facts = (ev: DayEvents, clock: string) => {
    const s = { ...summarizeDay(ev, DEFAULT_POLICY, open), events: ev };
    return { s, f: dayFacts(s, DEFAULT_POLICY, at(clock)) };
  };
  it("lists a 7:12 AM arrival as 12 minutes late", () => {
    const { s, f } = facts(day("07:12", null, null, null), "08:00");
    expect(f.late).toBe(12);
    expect(matchesFilter("late", s, f)).toBe(true);
    expect(matchesFilter("working", s, f)).toBe(true);
  });
  it("does not list an on-time arrival as late", () => {
    const { s, f } = facts(day("07:00", null, null, null), "08:00");
    expect(matchesFilter("late", s, f)).toBe(false);
  });
  it("counts running overtime only after 5:30 PM", () => {
    const ev = day("07:00", "12:00", "14:00", null);
    expect(facts(ev, "17:30").f.overtime).toBe(0);
    const later = facts(ev, "18:15").f;
    expect(later.overtime).toBe(45);
    expect(later.overtimeRunning).toBe(true);
  });
  it("keeps recorded overtime once the worker has checked out", () => {
    const f = facts(day("07:00", "12:00", "14:00", "18:00"), "19:00").f;
    expect(f.overtime).toBe(30);
    expect(f.overtimeRunning).toBe(false);
    expect(f.working).toBe(false);
  });
  it("reports a missing morning checkout once the afternoon has started", () => {
    expect(missingSoFar(day("07:00", null, null, null), at("11:00"), DEFAULT_POLICY)).toEqual([]);
    expect(missingSoFar(day("07:00", null, "14:00", null), at("15:00"), DEFAULT_POLICY)).toEqual([
      "morning_out",
    ]);
  });
  it("never reports a missing final checkout while the day is running", () => {
    expect(missingSoFar(day("07:00", "12:00", "14:00", null), at("20:00"), DEFAULT_POLICY)).toEqual(
      [],
    );
  });
  it("shows who is on break and who left early", () => {
    const onBreak = facts(day("07:00", "12:00", null, null), "12:30");
    expect(matchesFilter("break", onBreak.s, onBreak.f)).toBe(true);
    const early = facts(day("07:00", "12:00", "14:00", "16:20"), "16:30");
    expect(early.s.earlyDeparture).toBe(40);
    expect(matchesFilter("early", early.s, early.f)).toBe(true);
  });
  it("does not infer an expected session without a recorded shift", () => {
    const none = facts(NO_EVENTS, "07:30");
    expect(matchesFilter("waiting", none.s, none.f)).toBe(false);
    const done = facts(day("07:00", null, null, null), "07:30");
    expect(matchesFilter("waiting", done.s, done.f)).toBe(false);
  });
});

describe("photograph compression", () => {
  it("lowers the quality in proportion to how far over the limit a photograph is", () => {
    expect(nextQuality(0.72, 400_000, 200_000)).toBeLessThan(0.4);
    expect(nextQuality(0.72, 210_000, 200_000)).toBeLessThanOrEqual(0.64);
    expect(nextQuality(0.35, 900_000, 200_000)).toBe(0.3);
  });
});

describe("mandatory location for every attendance method", () => {
  const site = {
    latitude: 23.81,
    longitude: 90.4125,
    boundary_type: "circle",
    radius_m: 200,
    polygon: [],
    max_gps_accuracy_m: 100,
  };
  const t0 = 1_000_000;
  const inside = { latitude: 23.8105, longitude: 90.4125, accuracy: 20, takenAt: t0 };
  it("allows attendance with a fresh, accurate reading inside the boundary", () => {
    expect(locationVerdict(site, inside, t0 + 5000)).toMatchObject({ ok: true, problem: null });
  });
  it("blocks when the location cannot be detected", () => {
    expect(locationVerdict(site, null, t0).problem).toBe("no_reading");
  });
  it("blocks when the manager is outside the boundary", () => {
    expect(locationVerdict(site, { ...inside, latitude: 23.82 }, t0).problem).toBe("outside");
  });
  it("blocks when the accuracy is insufficient", () => {
    expect(locationVerdict(site, { ...inside, accuracy: 250 }, t0).problem).toBe("inaccurate");
  });
  it("blocks when the reading is outdated", () => {
    expect(locationVerdict(site, inside, t0 + GPS_FRESH_MS + 1).problem).toBe("stale");
    expect(locationVerdict(site, inside, t0 + GPS_FRESH_MS).ok).toBe(true);
  });
  it("blocks when the site has no valid boundary", () => {
    expect(locationVerdict({ ...site, latitude: null }, inside, t0).problem).toBe("no_boundary");
    const twoCorners = {
      ...site,
      boundary_type: "polygon",
      polygon: [
        [23.8, 90.4],
        [23.9, 90.5],
      ],
    };
    expect(locationVerdict(twoCorners, inside, t0).problem).toBe("no_boundary");
  });
  it("reads GPS coordinates typed into the map search", () => {
    expect(parseCoordinates("23.8103, 90.4125")).toEqual([23.8103, 90.4125]);
    expect(parseCoordinates(" 23.8103 90.4125 ")).toEqual([23.8103, 90.4125]);
    expect(parseCoordinates("Gulshan 2")).toBeNull();
    expect(parseCoordinates("123.5, 90")).toBeNull();
  });
});

describe("QR scan feedback", () => {
  it("says a repeated scan is already recorded", () => {
    expect(ineligibleReason("morning_in", day("07:00", null, null, null))).toBe(
      "Attendance already recorded",
    );
    expect(ineligibleReason("morning_in", day(null, null, null, null))).toBeNull();
  });
  it("refuses a checkout for a worker who is not checked in", () => {
    expect(ineligibleReason("final_out", day(null, null, null, null))).toBe(
      "Not currently checked in",
    );
    expect(ineligibleReason("morning_out", day(null, null, null, null))).toBe(
      "Not checked in this morning",
    );
  });
  it("marks arrivals after 7:00 AM and 2:00 PM as late", () => {
    expect(punctuality("morning_in", at("07:00"), DEFAULT_POLICY).text).toBe("On time");
    expect(punctuality("morning_in", at("07:12"), DEFAULT_POLICY)).toEqual({
      text: "Late by 12 minutes",
      tone: "warn",
    });
    expect(punctuality("afternoon_in", at("14:05"), DEFAULT_POLICY).text).toBe("Late by 5 minutes");
  });
  it("marks early departures and overtime eligibility from 5:31 PM", () => {
    expect(punctuality("final_out", at("16:30"), DEFAULT_POLICY).text).toBe(
      "Left 30 minutes early",
    );
    expect(punctuality("final_out", at("17:30"), DEFAULT_POLICY).text).toBe("On time");
    expect(punctuality("final_out", at("17:31"), DEFAULT_POLICY).text).toBe("Overtime eligible");
  });
});
