import { describe, expect, it } from "vitest";
import { registerTotals } from "@/lib/register-totals";
import { recordedWorkMinutes, savedDayEarnings } from "@/lib/monthly-workbooks";

describe("monthly attendance and salary reconciliation", () => {
  it.each([100, 500])("totals all %i matching employees with missing and zero days", (count) => {
    const rows = Array.from({ length: count }, () => ({
      net: "12505",
      cells: [
        { minutes: 530, overtime: 20, earnings: 12500n },
        { minutes: null, overtime: null, earnings: null },
        { minutes: 0, overtime: 0, earnings: 0n },
      ],
    }));
    expect(registerTotals(rows.slice(0, 100), 3).minutes).toBe(53000);
    expect(registerTotals(rows, 3)).toEqual({
      minutes: 530 * count,
      overtime: 20 * count,
      earnings: 12500n * BigInt(count),
      net: 12505n * BigInt(count),
      days: [
        { minutes: 530 * count, overtime: 20 * count, earnings: 12500n * BigInt(count) },
        { minutes: null, overtime: null, earnings: null },
        { minutes: 0, overtime: 0, earnings: 0n },
      ],
    });
  });

  it("keeps missing attendance blank and reviewed absence at zero", () => {
    const zero = { date: "2026-12-01", regular: 0, additional: 0, overtime: 0 };
    expect(recordedWorkMinutes(undefined)).toBeNull();
    expect(recordedWorkMinutes({ ...zero, status: "pending" })).toBeNull();
    expect(recordedWorkMinutes({ ...zero, status: "absent" })).toBe(0);
  });

  it("distinguishes imported zero, reviewed zero and an unobserved saved day", () => {
    const zero = {
      date: "2026-12-01",
      status: "absent",
      actualMinutes: 0,
      regularEarnings: "0",
      overtimeEarnings: "0",
    };
    expect(savedDayEarnings("draft", {}, zero, 0)).toBeNull();
    expect(savedDayEarnings("approved", {}, { ...zero, attendanceSource: "manual" }, 0)).toBe(0n);
    expect(savedDayEarnings("approved", {}, { ...zero, approvedLeaveUnits: 1 }, 0)).toBe(0n);
    expect(savedDayEarnings("historical", { dailyEarnings: [null, "0"] }, undefined, 0)).toBeNull();
    expect(savedDayEarnings("historical", { dailyEarnings: [null, "0"] }, undefined, 1)).toBe(0n);
  });
});
