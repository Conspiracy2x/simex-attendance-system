import { describe, expect, it } from "vitest";

import { normalizeEmploymentType, readImportDrafts, validateImport } from "@/lib/employee-import";

describe("employee spreadsheet import", () => {
  it.each([
    ["  PERMANENT  worker ", "permanent"],
    [" Contractual ", "contract"],
    ["  DAILY   Worker ", "daily"],
    ["daily-wage_worker", "daily"],
    ["Temp", "temporary"],
    ["", "daily"],
    ["Volunteer", undefined],
  ])("normalizes %j", (input, result) => {
    expect(normalizeEmploymentType(input)).toBe(result);
  });

  it("matches site teams and deduplicates missing team names before confirmation", () => {
    const drafts = readImportDrafts([
      ["Employee ID", "Name", "Team"],
      ["1", "First", " SITE   Management "],
      ["2", "Second", " ERECTION    TEAM "],
      ["3", "Third", "erection team"],
      ["4", "Fourth", "Unassigned"],
      ["5", "Fifth", ""],
      ["6", "", "Should Not Be Created"],
    ]);
    const result = validateImport(drafts, new Set(), [
      { id: "site-team", name: "Site Management" },
    ]);
    expect([...result.missingTeams]).toEqual([["erection team", "Erection Team"]]);
    expect(result.newEmployees.map(({ employee }) => employee?.team_id)).toEqual([
      "site-team",
      null,
      null,
      null,
      null,
    ]);
    expect(result.invalidCount).toBe(1);

    const teams = [{ id: "created", name: "Erection Team" }];
    const after = validateImport(drafts, new Set(), teams);
    expect(after.newEmployees.slice(1, 3).map(({ employee }) => employee?.team_id)).toEqual([
      "created",
      "created",
    ]);
  });

  it("reclassifies an edited invalid row and keeps source line numbers", () => {
    const drafts = readImportDrafts([
      ["Employee ID", "Name", "Employment Type", "Joining Date"],
      ["a1", "Existing", "daily", ""],
      [],
      ["a2", "Worker", "?", "31/02/2026"],
    ]);
    const before = validateImport(drafts, new Set(["a1"]), []);
    expect(before.existingCount).toBe(1);
    expect(before.invalidCount).toBe(1);
    const invalid = drafts[1]!;
    expect(invalid.line).toBe(4);
    const after = validateImport(
      [
        {
          ...invalid,
          values: {
            ...invalid.values,
            "Employment Type": "Contractual",
            "Joining Date": "28/02/2026",
          },
        },
      ],
      new Set(),
      [],
    );
    expect(after.newEmployees[0]?.employee).toMatchObject({
      employment_type: "contract",
      joining_date: "2026-02-28",
    });
  });

  it("supports assigning missing employee codes in the preview", () => {
    const [draft] = readImportDrafts([["Name"], ["New Worker"]]);
    expect(draft?.values["Employee ID"]).toBe("");
    expect(validateImport([draft!], new Set(), []).entries[0]?.problems).toContain(
      "Enter an employee ID.",
    );
    const edited = { ...draft!, values: { ...draft!.values, "Employee ID": "NEW-1" } };
    expect(validateImport([edited], new Set(), []).newEmployees).toHaveLength(1);
    expect(validateImport([edited], new Set(["new-1"]), []).newEmployees).toHaveLength(0);
  });

  it("keeps the employee ID, staff type and designation independent", () => {
    const drafts = readImportDrafts([
      ["Employee ID", "Name", "Designation", "Staff Type", "Employment Type"],
      ["00017", "Synthetic Worker", "Supervisor", "Rigger", "Temporary"],
      ["00018", "Synthetic Worker B", "CM", "", "Permanent"],
      ["00019", "Synthetic Worker C", "Helper", "x".repeat(81), "Daily"],
    ]);
    const result = validateImport(drafts, new Set(), []);
    expect(result.newEmployees[0]?.employee).toMatchObject({
      employee_code: "00017",
      designation: "Supervisor",
      staff_type: "Rigger",
      employment_type: "temporary",
    });
    expect(result.newEmployees[1]?.employee?.staff_type).toBeUndefined();
    expect(result.entries[2]?.problems).toContain("Staff Type must be 80 characters or fewer.");
  });

  it("previews thousands of rows without duplicating team candidates", () => {
    const drafts = readImportDrafts([
      ["Employee ID", "Name", "Team"],
      ...Array.from({ length: 2500 }, (_, index) => [`E${index}`, "Worker", `Crew ${index % 12}`]),
    ]);
    const result = validateImport(drafts, new Set(), []);
    expect(result.newEmployees).toHaveLength(2500);
    expect(result.missingTeams.size).toBe(12);
  });
});

it("keeps legacy Department separate and recognizes Staff and Stuff headings", () => {
  const [explicit] = readImportDrafts([
    ["Employee ID", "Name", "Designation", "Staff", "Department"],
    ["0007", "Synthetic worker", "Supervisor", "Rigger", "Mechanical"],
  ]);
  expect(explicit).toMatchObject({
    values: { "Employee ID": "0007", "Staff Type": "Rigger", Designation: "Supervisor" },
    legacyDepartment: "Mechanical",
  });
  const [legacy] = readImportDrafts([
    ["Employee ID", "Name", "Designation", "Department"],
    ["0008", "Synthetic worker", "Safety Officer", "Civil"],
  ]);
  expect(legacy).toMatchObject({
    values: { "Staff Type": "", Designation: "Safety Officer" },
    legacyDepartment: "Civil",
  });
  const [stuff] = readImportDrafts([
    ["Employee ID", "Name", "Stuff"],
    ["0009", "Synthetic worker", "Welder"],
  ]);
  expect(stuff?.values["Staff Type"]).toBe("Welder");
});
