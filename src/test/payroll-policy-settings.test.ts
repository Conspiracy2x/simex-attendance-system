import { describe, expect, it } from "vitest";

import {
  overtimeExample,
  payrollPolicyDraft,
  policySaveMessage,
  readOvertimeRate,
} from "@/lib/payroll/policy-settings";

describe("payroll policy settings", () => {
  function draft() {
    const data = new FormData();
    data.set("date", "2026-12-31");
    data.set("eligibility", "attendance_policy");
    data.set("method", "multiplier");
    data.set("multiplier", "1.3333");
    data.set("approval", "on");
    data.set("leave", "on");
    return data;
  }

  it("sends exactly the selected overtime method together with the other settings", () => {
    const data = draft();
    expect(payrollPolicyDraft(data, new Set())).toEqual({
      effectiveFrom: "2026-12-31",
      overtimeBasis: "attendance_policy",
      fixed: null,
      bps: 13_333,
      approvalRequired: true,
      payLeave: true,
      payHolidays: false,
      payAdditional: false,
    });
    data.set("method", "fixed");
    data.set("fixed", "0");
    expect(payrollPolicyDraft(data, new Set())).toMatchObject({ fixed: "0", bps: null });
  });

  it.each([
    ["date", "", "effective date"],
    ["date", "2026-02-30", "effective date"],
    ["eligibility", "", "hours qualify"],
    ["method", "", "calculation method"],
    ["multiplier", "", "overtime multiplier"],
    ["multiplier", "10.0001", "overtime multiplier"],
    ["multiplier", "1.23456", "overtime multiplier"],
  ])("rejects invalid %s %j before saving", (name, value, message) => {
    const data = draft();
    data.set(name, value);
    expect(() => payrollPolicyDraft(data, new Set())).toThrow(message);
  });

  it("keeps database rate bounds and exact decimal rounding in the example", () => {
    expect(readOvertimeRate("multiplier", "0.0001")).toEqual({ fixed: null, bps: 1 });
    expect(readOvertimeRate("multiplier", "10")).toEqual({ fixed: null, bps: 100_000 });
    expect(readOvertimeRate("fixed", "999999999999.99").fixed).toBe("99999999999999");
    expect(() => readOvertimeRate("fixed", "1000000000000")).toThrow();
    expect(() => readOvertimeRate("fixed", "-1")).toThrow();
    expect(() => readOvertimeRate("fixed", "0.001")).toThrow();
    expect(overtimeExample("multiplier", "1.3333")).toContain("BDT 266.66");
    expect(overtimeExample("fixed", "150.55")).toContain("BDT 301.10");
    expect(overtimeExample("fixed", "invalid")).toBeNull();
  });

  it("gives the same duplicate-date guidance before saving and after a concurrent save", () => {
    const message = policySaveMessage(
      new Error(
        'duplicate key value violates unique constraint "policies_site_id_effective_from_key"',
      ),
      "save",
    );
    expect(() => payrollPolicyDraft(draft(), new Set(["2026-12-31"]))).toThrow(message);
    expect(message).toContain("Choose a different date");
    expect(policySaveMessage(new Error("permission denied"), "confirm")).toContain("permission");
    expect(
      policySaveMessage(new Error("Draft policy is no longer available."), "confirm"),
    ).toContain("Reload");
    expect(policySaveMessage(new Error("unexpected database detail"), "save")).not.toContain(
      "database",
    );
  });
});
