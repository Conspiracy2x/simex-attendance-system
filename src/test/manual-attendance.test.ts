import { describe, expect, it } from "vitest";

import { DEFAULT_POLICY } from "@/lib/attendance-rules";
import { manualWorkMinutes } from "@/lib/manual-work-minutes";

describe("manual attendance intervals", () => {
  const full = { mi: 390, mo: 720, ai: 840, fo: 1020, oi: 1050, oo: 1110 };

  it("classifies only recorded work and excludes the gap before overtime", () => {
    expect(manualWorkMinutes(full, DEFAULT_POLICY)).toEqual({
      regularMinutes: 480,
      additionalMinutes: 30,
      overtimeMinutes: 60,
    });
  });

  it("uses the site threshold and the site's chosen overtime start rule", () => {
    const laterCheckout = { ...full, fo: 1080, oi: null, oo: null };
    expect(manualWorkMinutes(laterCheckout, DEFAULT_POLICY)?.overtimeMinutes).toBe(30);
    expect(
      manualWorkMinutes(laterCheckout, { ...DEFAULT_POLICY, overtimeMethod: "from_regular_end" })
        ?.overtimeMinutes,
    ).toBe(60);
    expect(manualWorkMinutes({ ...full, oo: 1050 }, DEFAULT_POLICY)).toBeNull();
  });

  it("rejects missing pairs, intersecting shifts, and an overnight end time", () => {
    for (const patch of [{ oi: null }, { oi: 1000 }, { oo: 1440 }, { ai: 700 }]) {
      expect(manualWorkMinutes({ ...full, ...patch }, DEFAULT_POLICY)).toBeNull();
    }
  });
});
