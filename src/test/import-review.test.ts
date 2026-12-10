import { describe, expect, it } from "vitest";

import { parseCsv } from "@/lib/employee-import";
import { matchesImportFilter, skippedImportCsv } from "@/lib/import-review";

describe("import review", () => {
  it("lets records appear in both their matching and error filters", () => {
    const rows = [
      { matched: true, invalid: false },
      { matched: true, invalid: true },
      { matched: false, invalid: false },
      { matched: false, invalid: true },
    ];
    expect(rows.filter((row) => matchesImportFilter("all", row))).toEqual(rows);
    expect(rows.filter((row) => matchesImportFilter("matched", row))).toEqual(rows.slice(0, 2));
    expect(rows.filter((row) => matchesImportFilter("unmatched", row))).toEqual(rows.slice(2));
    expect(rows.filter((row) => matchesImportFilter("errors", row))).toEqual([rows[1], rows[3]]);
  });

  it("exports skipped rows without interpreting workbook values as formulas", () => {
    const csv = skippedImportCsv([
      { row: 12, code: "=1+1", name: 'Worker, "A"', reason: "No employee match." },
      { row: "Payroll row 3", code: "@test", name: " +2", reason: "Excluded in the preview." },
    ]);
    expect(parseCsv(csv)).toEqual([
      ["Workbook row", "Employee code", "Employee name", "Reason"],
      ["12", "'=1+1", 'Worker, "A"', "No employee match."],
      ["Payroll row 3", "'@test", "' +2", "Excluded in the preview."],
    ]);
  });
});
