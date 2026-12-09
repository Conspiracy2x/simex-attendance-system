import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";

import { DEFAULT_POLICY, NO_EVENTS } from "@/lib/attendance-rules";
import {
  calculatePayroll,
  type PayrollDayInput,
  type PayrollPolicy,
  type SalaryVersion,
} from "@/lib/payroll/calculation";
import {
  matchPayrollImport,
  readHistoricalSheet,
  readSalaryStructures,
  STANDARD_HISTORICAL_COLUMNS,
} from "@/lib/payroll/import-preview";
import { allocatePayrollExpense, payrollBalance } from "@/lib/payroll/ledger";
import { parseMoney } from "@/lib/payroll/money";
import { readPayrollWorkbook, previewSylhetWorkbook } from "@/lib/payroll/workbook";

const base: SalaryVersion = {
  id: "v1",
  category: "worker",
  method: "hourly",
  effectiveFrom: "2026-11-01",
  monthlyBasic: 2_400_000n,
  monthlyMinutes: 240 * 60,
  salaryDays: 30,
  standardDailyMinutes: 480,
  allowances: [],
};
const policy: PayrollPolicy = {
  versionId: "policy-1",
  confirmed: true,
  overtime: {
    eligibility: "attendance_policy",
    approvalRequired: true,
    rate: { kind: "multiplier", basisPoints: 20_000 },
  },
  payAdditionalAtRegularRate: true,
  payApprovedLeave: true,
  payHolidays: true,
};
const day: PayrollDayInput = {
  date: "2026-11-01",
  attendancePolicy: DEFAULT_POLICY,
  events: { mi: 420, mo: 720, ai: 840, fo: 1020 },
  context: { holiday: false, workingDay: true, leave: null, closed: "past" },
};
const run = (versions: SalaryVersion[], days = [day], p = policy) =>
  calculatePayroll({ versions, days, policy: p, calendarDays: 30, adjustments: [] });

describe("payroll calculations", () => {
  it.each([
    [240, 80_000n],
    [360, 53_333n],
  ])("uses the employee divisor of %i hours", (hours, amount) => {
    expect(run([{ ...base, monthlyMinutes: hours * 60 }]).regular).toBe(amount);
  });

  it("honors revisions on the date they take effect, without rounding the input rates first", () => {
    const result = run(
      [base, { ...base, id: "v2", effectiveFrom: "2026-11-02", hourlyRate: 12_500n }],
      [day, { ...day, date: "2026-11-02" }],
    );
    expect(result.days.map((row) => row.salaryVersionId)).toEqual(["v1", "v2"]);
    expect(result.regular).toBe(180_000n);
  });

  it("supports fixed monthly, daily wage, and controlled custom methods", () => {
    const month = Array.from({ length: 30 }, (_, i) => ({
      ...day,
      date: `2026-11-${String(i + 1).padStart(2, "0")}`,
    }));
    expect(run([{ ...base, method: "monthly", monthlyBasic: 100_000n }], month).regular).toBe(
      100_000n,
    );
    expect(run([{ ...base, method: "daily", dailyRate: 85_000n }]).regular).toBe(85_000n);
    expect(
      run([{ ...base, method: "custom", customBasis: "daily", dailyRate: 74_000n }]).regular,
    ).toBe(74_000n);
  });

  it("deducts absence once, credits paid leave, and prorates food on payable days", () => {
    const absent = { ...day, date: "2026-11-02", events: NO_EVENTS };
    const leave = {
      ...absent,
      date: "2026-11-03",
      context: { ...day.context, leave: "full" as const },
    };
    const v: SalaryVersion = {
      ...base,
      allowances: [{ id: "food", basis: "prorated", amount: 250_000n }],
    };
    const fixed = run([{ ...v, method: "monthly" }], [day, absent, leave]);
    expect(fixed.deductions).toBe(80_000n);
    expect(fixed.allowances).toBe(16_667n);
    expect(run([v], [day, absent, leave]).deductions).toBe(0n);
  });

  it("does not pay approved unpaid leave or deduct it twice on hourly payroll", () => {
    const unpaid = {
      ...day,
      events: NO_EVENTS,
      unpaidLeave: true,
      context: { ...day.context, leave: "full" as const },
    };
    expect(run([base], [unpaid])).toMatchObject({ regular: 0n, deductions: 0n });
    expect(run([{ ...base, method: "monthly" }], [unpaid])).toMatchObject({
      regular: 80_000n,
      deductions: 80_000n,
    });
  });

  it("tracks worked and eligible overtime independently from approved payable minutes", () => {
    const late = { ...day, events: { ...day.events, fo: 1080 } };
    expect(run([base], [late]).issues).toContain("2026-11-01: overtime approval is pending.");
    const result = run(
      [base],
      [{ ...late, overtimeApproval: { status: "approved", minutes: 20 } }],
    );
    expect(result.days[0]).toMatchObject({
      actualMinutes: 540,
      eligibleOvertimeMinutes: 30,
      payableOvertimeMinutes: 20,
    });
    expect(result.overtime).toBe(6_667n);
  });

  it("flags incomplete days, unconfirmed policy and repeated adjustments", () => {
    const incomplete = { ...day, events: { ...day.events, fo: null } };
    const adjustment = {
      id: "advance-1",
      kind: "advance" as const,
      amount: 500n,
      reason: "Advance repayment",
    };
    const result = calculatePayroll({
      versions: [base],
      policy: { ...policy, confirmed: false },
      calendarDays: 30,
      days: [incomplete],
      adjustments: [adjustment, adjustment],
    });
    expect(result.days).toHaveLength(0);
    expect(result.deductions).toBe(500n);
    expect(result.issues).toEqual(
      expect.arrayContaining([
        "Payroll policy requires management confirmation.",
        "2026-11-01: attendance requires review.",
        "A payroll adjustment is invalid or duplicated.",
      ]),
    );
  });
});

describe("payment, advance and allocation checks", () => {
  it("reconciles partial and full settlement and rejects repeats and overpayments", () => {
    expect(payrollBalance(110n, [{ id: "part", amount: 40n }])).toEqual({
      settled: 40n,
      outstanding: 70n,
    });
    expect(
      payrollBalance(110n, [
        { id: "part", amount: 40n },
        { id: "rest", amount: 70n },
      ]).outstanding,
    ).toBe(0n);
    expect(() =>
      payrollBalance(110n, [
        { id: "part", amount: 40n },
        { id: "part", amount: 40n },
      ]),
    ).toThrow();
    expect(() => payrollBalance(110n, [{ id: "part", amount: 111n }])).toThrow();
  });

  it("allocates the last poisha once and rejects incomplete percentage allocations", () => {
    expect(
      allocatePayrollExpense(101n, {
        method: "percentage",
        rows: [
          { projectId: "a", weight: 5000 },
          { projectId: "b", weight: 5000 },
        ],
      }),
    ).toEqual([
      { projectId: "a", amount: 51n },
      { projectId: "b", amount: 50n },
    ]);
    expect(() =>
      allocatePayrollExpense(101n, {
        method: "percentage",
        rows: [{ projectId: "a", weight: 7000 }],
      }),
    ).toThrow();
  });
});

describe("salary workbook previews", () => {
  it("prefers employee codes, requires name confirmation, and flags a repeated employee", () => {
    const employees = [{ id: "id", code: "S1", name: "Example Worker" }];
    const matches = matchPayrollImport(
      [
        { code: "", name: "example   worker" },
        { code: " s1 ", name: "Other name" },
        { code: "", name: "Example Worker", confirmation: "id" },
      ],
      employees,
    );
    expect(matches).toEqual([
      { matched: null, suggestions: employees, duplicate: false },
      { matched: employees[0], suggestions: employees, duplicate: false },
      { matched: employees[0], suggestions: employees, duplicate: true },
    ]);
  });

  it("applies workbook formulas only as cached data", () => {
    const payload = zipSync({
      "xl/workbook.xml": strToU8(
        '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Salary" r:id="r1"/></sheets></workbook>',
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        '<worksheet><sheetData><row r="2"><c r="B2" t="inlineStr"><is><t>Example</t></is></c><c r="E2"><f>1+2</f><v>3</v></c><c r="L2"><f>UNKNOWN()</f></c></row></sheetData></worksheet>',
      ),
    });
    const sheets = readPayrollWorkbook(payload);
    const rows = readHistoricalSheet(sheets.get("Salary")!, STANDARD_HISTORICAL_COLUMNS);
    expect(rows[0]?.basic).toBe(300n);
    expect(rows[0]?.net).toBeNull();
    expect(rows[0]?.issues).toContain("Net payable: formula has no usable cached value.");
  });

  it("maps columns, reads a 360-hour salary structure, and flags impossible dates", () => {
    const rows = [
      [
        "Worker code",
        "Role",
        "Method",
        "Monthly Basic",
        "Monthly Hours",
        "Monthly Salary Days",
        "Daily Hours",
        "Effective Date",
      ],
      ["E1", "Worker", "Hourly", "24000", 360, 30, 8, "2026-11-31"],
    ].map((row) => row.map((value) => ({ value })));
    expect(readSalaryStructures(rows, { "Employee ID": 0, Category: 1 })[0]).toMatchObject({
      code: "E1",
      monthlyMinutes: 21_600,
      monthlyBasic: parseMoney("24000"),
      issues: ["Effective Date must be a valid ISO date stored as text (YYYY-MM-DD)."],
    });
  });

  const path = process.env["SIMEX_PRIVATE_PAYROLL_FIXTURE"];
  it.skipIf(!path)("reads the private reference for aggregate reconciliation", () => {
    const sheets = readPayrollWorkbook(readFileSync(path!));
    expect([...sheets.keys()]).toEqual(
      expect.arrayContaining(["Staff", "Opt.", "Worker", "Data", "Summary"]),
    );
    const previews = previewSylhetWorkbook(sheets);
    expect(previews.every((preview) => preview.rows.length > 0 && preview.expected !== null)).toBe(
      true,
    );
    console.info(
      previews.map((preview) => ({
        sheet: preview.sheet,
        rows: preview.rows.length,
        flagged: preview.rows.filter((row) => row.issues.length > 0).length,
        summaryMatchesAtPoisha: preview.difference === 0n,
      })),
    );
  });
});
