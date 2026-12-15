import { describe, expect, it } from "vitest";
import { duplicateImportKeys, importSelection, updateImportSelection } from "@/lib/import-review";
import {
  EMPTY_HISTORY_FILTERS,
  filterHistoryRows,
  isSavedAttendanceDuplicate,
} from "@/lib/payroll/history-selection";

const records = Array.from({ length: 101 }, (_, index) => ({
  key: String(index),
  text: `Worker ${index} ${index % 2 ? "Bridge" : "Office"}`,
  date: index % 5 === 0 ? "2026-12-13" : "2026-12-12",
  shift: index % 2 ? "night" : "day",
  staffType: index % 2 ? " Site   Engineer " : "Rigger",
  valid: index < 95,
  needsReview: index === 95,
  duplicate: index === 96 || index === 97,
  unmatched: index === 98,
}));

describe("historical attendance selection", () => {
  it("combines search, validation, inclusion, shift, date and staff type across pages", () => {
    const excluded = new Set<string>();
    const filters = {
      ...EMPTY_HISTORY_FILTERS,
      status: "valid" as const,
      shift: "night",
      date: "2026-12-12",
      staffType: "site engineer",
    };
    const matching = filterHistoryRows(records, filters, " Bridge ", excluded);
    expect(matching.length).toBe(38);
    const keys = new Set(matching.map(({ key }) => key));
    const next = updateImportSelection(records, keys, excluded, "exclude");
    expect(next.has(matching[24]!.key)).toBe(true);
    expect(importSelection(records, keys, next)).toMatchObject({
      total: 101,
      selected: 63,
      excluded: 38,
      outside: 63,
      validSelected: 57,
    });
    expect(
      filterHistoryRows(records, { ...filters, inclusion: "included" }, "Bridge", next),
    ).toEqual([]);
    expect(
      filterHistoryRows(records, { ...filters, inclusion: "excluded" }, "Bridge", next),
    ).toEqual(matching);
    const narrowed = new Set(
      filterHistoryRows(records, filters, "Worker 13", next).map(({ key }) => key),
    );
    const included = updateImportSelection(records, narrowed, next, "include");
    expect(included.size).toBe(37);
    expect(included.has("13")).toBe(false);
    expect(included.has("31")).toBe(true);
  });

  it("selects valid rows throughout the workbook and can deselect every record", () => {
    const unrelatedFilter = new Set(["95"]);
    const allOff = updateImportSelection(records, unrelatedFilter, new Set(), "none");
    expect(allOff.size).toBe(101);
    const validOnly = updateImportSelection(records, unrelatedFilter, allOff, "valid");
    expect([...validOnly]).toEqual(["95", "96", "97", "98", "99", "100"]);
    expect(
      filterHistoryRows(records, { ...EMPTY_HISTORY_FILTERS, status: "review" }, "", validOnly).map(
        ({ key }) => key,
      ),
    ).toEqual(["95"]);
    expect(
      filterHistoryRows(
        records,
        { ...EMPTY_HISTORY_FILTERS, status: "unmatched" },
        "",
        validOnly,
      ).map(({ key }) => key),
    ).toEqual(["98"]);
  });

  it("excludes every copy of a duplicate even outside the current filter", () => {
    const duplicateKeys = duplicateImportKeys([
      "employee:2026-12-12",
      "other:2026-12-12",
      "employee:2026-12-12",
    ]);
    expect([...duplicateKeys]).toEqual(["employee:2026-12-12"]);
    expect(isSavedAttendanceDuplicate("Historical attendance already exists on this date.")).toBe(
      true,
    );
    expect(
      isSavedAttendanceDuplicate("Live attendance or a correction already exists on this date."),
    ).toBe(true);
    expect(
      isSavedAttendanceDuplicate(
        "A different comparison total already exists for this employee and month.",
      ),
    ).toBe(false);
    expect([
      ...updateImportSelection(records, new Set(["1"]), new Set(["5"]), "duplicates"),
    ]).toEqual(["5", "96", "97"]);
  });
});
