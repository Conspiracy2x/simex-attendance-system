import { describe, expect, it } from "vitest";
import { formatDuration } from "@/lib/attendance-rules";
import { reportSheet, reportTotals } from "@/lib/report-workbook";
import { readImportDrafts, validateImport } from "@/lib/employee-import";

describe("employee information and report values", () => {
  it("renders full singular/plural durations and supports totals past 24 hours", () => {
    expect([0, 1, 15, 50, 60, 80, 510, 14445].map((minutes) => formatDuration(minutes))).toEqual([
      "0 minutes",
      "1 minute",
      "15 minutes",
      "50 minutes",
      "1 hour",
      "1 hour 20 minutes",
      "8 hours 30 minutes",
      "240 hours 45 minutes",
    ]);
    const headers = ["Employee ID", "Regular (min)", "Date", "Gross (BDT)"];
    const rows = [["001", 14445, "2026-12-12", "35.05"]];
    const sheet = reportSheet({
      title: "Report",
      headers,
      rows,
      totals: reportTotals(headers, rows),
    });
    expect(sheet.data[2]?.[0]).toMatchObject({ fontWeight: "bold", textColor: "#000000" });
    expect(sheet.data[3]?.[0]).toMatchObject({ value: "001" });
    expect(sheet.data[3]?.[1]).toMatchObject({
      value: 14445 / 1440,
      format: expect.stringContaining("[h]"),
    });
    expect(sheet.data[3]?.[2]).toMatchObject({ value: new Date("2026-12-12T00:00:00Z") });
    expect(sheet.data[3]?.[3]).toMatchObject({ value: 35.05 });
    expect(sheet.data[4]?.[1]).toMatchObject({ fontWeight: "bold", value: 14445 / 1440 });
  });

  it("keeps old employee imports compatible and requires payment permission for optional sensitive fields", () => {
    const file = readImportDrafts([
      ["Employee ID", "Name", "Mobile", "Email", "Bank account number"],
      ["E-1", "Test", "01700000000", "worker@example.test", "001234"],
    ]);
    const oldFile = readImportDrafts([
      ["Employee ID", "Name", "Mobile"],
      ["E-2", "Old template", "01700000001"],
    ]);
    expect(validateImport(oldFile, new Set(), []).newEmployees).toHaveLength(1);
    expect(validateImport(file, new Set(), []).entries[0]?.problems.join(" ")).toMatch(
      /explicit access/,
    );
    const allowed = validateImport(file, new Set(), [], true);
    expect(allowed.newEmployees[0]?.payment?.bank_number).toBe("001234");
    expect(allowed.newEmployees[0]?.employee?.mobile_number).toBe("01700000000");
    expect(allowed.newEmployees[0]?.employee?.profile_details?.email).toBe("worker@example.test");
  });
});
