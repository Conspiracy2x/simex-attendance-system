import { attendanceWorkbook, salaryWorkbook } from "@/lib/monthly-workbooks";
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

  it("keeps every report cell bordered and uses elapsed time with the correct unit labels", () => {
    const cases = [
      [0, '[m]" minutes"'],
      [1, '[m]" minute"'],
      [50, '[m]" minutes"'],
      [60, '[h]" hour"'],
      [61, '[h]" hour "m" minute"'],
      [80, '[h]" hour "m" minutes"'],
      [90, '[h]" hour "m" minutes"'],
      [480, '[h]" hours"'],
      [14400, '[h]" hours"'],
      [14445, '[h]" hours "m" minutes"'],
    ] as const;
    const headers = ["Employee", "Worked minutes", "Break (min)", "Check-in", "Gross (BDT)"];
    const sheet = reportSheet({
      title: "Working hours",
      headers,
      rows: cases.map(([minutes]) => ["Employee", minutes, null, "7:00 AM", "1250.50"]),
      totals: ["Total", 14400],
    });
    const [heading, ...rows] = sheet.data.slice(2);
    const style = { borderStyle: "thin", borderColor: "#000000", backgroundColor: "#FFFFFF" };
    for (const cell of heading ?? []) expect(cell).toMatchObject({ ...style, fontWeight: "bold" });
    for (const row of rows) {
      expect(row).toHaveLength(headers.length);
      for (const cell of row) expect(cell).toMatchObject(style);
    }
    cases.forEach(([minutes, format], index) => {
      expect(rows[index]?.[1]).toMatchObject({ value: minutes / 1440, format });
      expect(rows[index]?.[2]).toMatchObject({ value: "" });
      expect(rows[index]?.[3]).toMatchObject({ value: "7:00 AM" });
      expect(rows[index]?.[4]).toMatchObject({ value: 1250.5, format: "#,##0.00" });
    });
    for (const cell of rows.at(-1) ?? []) expect(cell).toMatchObject({ fontWeight: "bold" });
    expect(rows.at(-1)?.[1]).toMatchObject({ value: 10, format: '[h]" hours"' });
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

describe("separate monthly workbooks", () => {
  const site = { name: "Head Office Test", department: "site_office" };
  it.each([
    ["2025-02", 28],
    ["2024-02", 29],
    ["2026-11", 30],
    ["2026-12", 31],
  ])("uses every date for %s", (month, days) => {
    const workbook = attendanceWorkbook(site, month, "2026-12-13", []);
    expect(workbook.headers.filter((value) => value.startsWith(month + "-"))).toHaveLength(days);
  });

  it("keeps an explicit half day numeric and genuinely unrecorded dates blank", () => {
    const options = attendanceWorkbook(site, "2026-12", "2026-12-13", [
      {
        name: "Demo employee",
        code: "001",
        days: [
          { date: "2026-12-01", status: "half_day", regular: 239, additional: 0, overtime: 0 },
          { date: "2026-12-03", status: "absent", regular: 0, additional: 0, overtime: 0 },
        ],
      },
    ]);
    const sheet = reportSheet(options);
    expect(sheet.data[3]?.[1]).toMatchObject({ value: "001", format: "@" });
    expect(sheet.data[3]?.[5]).toMatchObject({
      value: 239 / 1440,
      format: expect.stringContaining("Half day"),
    });
    expect(sheet.data[3]?.[6]?.value).toBeUndefined();
    expect(sheet.data[3]?.[7]).toMatchObject({ value: "A" });
    expect(sheet.data[4]?.[5]).toMatchObject({ value: 239 / 1440 });
    expect(options.headers.join(" ")).not.toMatch(/salary|BDT/i);
  });

  it("keeps historical blanks and explicit zeros separate from approved payable balances", () => {
    const options = salaryWorkbook(site, "2026-12", "2026-12-13", [
      {
        full_name: "Demo employee",
        employee_code: "001",
        designation: "Tester",
        status: "historical",
        net: "4500",
        paid: "0",
        calculation: { basic: "4500", gross: "4500", dailyEarnings: ["3000", "0", null, "1500"] },
      },
    ]);
    const sheet = reportSheet(options);
    const first = options.headers.indexOf("2026-12-01");
    expect(sheet.data[3]?.[first]).toMatchObject({ value: 30 });
    expect(sheet.data[3]?.[first + 1]).toMatchObject({ value: 0 });
    expect(sheet.data[3]?.[first + 2]?.value).toBeUndefined();
    expect(sheet.data[3]?.[options.headers.indexOf("Paid (BDT)")]?.value).toBeUndefined();
    expect(sheet.data[3]?.[options.headers.indexOf("Net payable (BDT)")]).toMatchObject({
      value: 45,
    });
  });
});

describe("combined attendance and salary workbook", () => {
  it("reconciles saved earnings and attendance, including fixed staff, overnight work, transfers and blanks", async () => {
    const { combinedWorkbook } = await import("@/lib/combined-workbook");
    const site = { name: "Synthetic Head Office", department: "head_office" };
    const period = "2024-02";
    const generated = "2024-02-20";
    const employees = ["fixed", "night", "transfer", "missing", "historical"].map((id, i) => ({
      id,
      employee_code: `00${i + 1}`,
      full_name: id,
      designation: "Synthetic",
      staff_type: "Test staff",
    }));
    const attendance = employees.slice(0, 3).map((employee, i) => ({
      id: employee.id,
      code: employee.employee_code,
      name: employee.full_name,
      teamId: null,
      days: [
        {
          date: "2024-02-01",
          status: "present",
          regular: i === 0 ? 420 : 480,
          additional: 0,
          overtime: i === 1 ? 60 : 0,
          ...(i === 1 ? { shiftType: "night" as const } : {}),
        },
      ],
    }));
    const salary = (
      i: number,
      status: string,
      calculation: Parameters<typeof salaryWorkbook>[3][number]["calculation"],
    ) => ({
      ...employees[i]!,
      employee_id: employees[i]!.id,
      status,
      net: "13000",
      paid: null,
      calculation,
    });
    const salaries = [
      salary(0, "approved", {
        monthlyBasic: "3000000",
        hourlyRate: "15000",
        effectiveOvertimeRate: "15000",
        regular: "15000",
        overtime: "0",
        allowances: "0",
        gross: "15000",
        advance: "1000",
        deductions: "2000",
        days: [
          {
            date: "2024-02-01",
            status: "present",
            attendanceSource: "excel",
            actualMinutes: 420,
            regularMinutes: 480,
            additionalMinutes: 0,
            eligibleOvertimeMinutes: 0,
            payableMinutes: 480,
            payableOvertimeMinutes: 0,
            regularEarnings: "15000",
            overtimeEarnings: "0",
          },
        ],
      }),
      salary(1, "draft", {
        issues: ["Needs review"],
        regular: "12000",
        overtime: "2000",
        deductions: "1000",
        days: [
          {
            date: "2024-02-01",
            status: "present",
            shiftType: "night",
            attendanceSource: "live",
            actualMinutes: 540,
            regularMinutes: 480,
            additionalMinutes: 0,
            eligibleOvertimeMinutes: 90,
            payableMinutes: 540,
            payableOvertimeMinutes: 60,
            regularEarnings: "12000",
            overtimeEarnings: "2000",
          },
        ],
      }),
      salary(4, "historical", {
        dailyHours: [0, null],
        dailyEarnings: ["0", null],
        advance: "1000",
        deductions: "2000",
      }),
    ];
    const book = combinedWorkbook(site, period, generated, employees, attendance, salaries);
    const index = (header: string) => book.headers.indexOf(header);
    expect(book.headerGroups.filter(({ columns }) => columns === 2)).toHaveLength(29);
    expect(book.title).toContain("Includes Drafts");
    const [fixed, night, transfer, missing, historical] = book.rows;
    expect(fixed?.[index("Actual Hours (min)")]).toBe(420);
    expect(fixed?.[index("Total Payable Hours (min)")]).toBe(480);
    expect(fixed?.[index("Other Deductions (BDT)")]).toBe("10.00");
    expect(fixed?.[index("Payment Status")]).toBe("Unpaid");
    expect(night?.[index("Payroll Status")]).toBe("Draft · needs review");
    expect(night?.[index("Total Overtime Hours (min)")]).toBe(90);
    expect(night?.[index("Payable Overtime Hours (min)")]).toBe(60);
    expect(night?.[index("Other Deductions (BDT)")]).toBeNull();
    expect(transfer?.[index("Actual Hours (min)")]).toBe(480);
    expect(transfer?.[index("Net Payable (BDT)")]).toBeNull();
    expect(missing?.[index("Actual Hours (min)")]).toBeNull();
    expect(historical?.[index("Actual Hours (min)")]).toBe(0);
    expect(historical?.[index("Daily Earnings (BDT)")]).toBe("0.00");
    expect(historical?.[index("Daily Earnings (BDT)") + 2]).toBeNull();
    expect(historical?.[index("Other Deductions (BDT)")]).toBe("20.00");
    expect(book.totals[index("Total Payable Hours (min)")]).toBe(1020);
    expect(book.totals[index("Net Payable (BDT)")]).toBe("390.00");
    expect(book.totals[index("Hourly Rate (BDT)")]).toBeNull();

    const attendanceOnly = attendanceWorkbook(site, period, generated, attendance);
    expect(book.totals[index("Actual Hours (min)")]).toBe(
      attendanceOnly.totals[attendanceOnly.headers.indexOf("2024-02-01")],
    );
    const salaryOnly = salaryWorkbook(site, period, generated, salaries);
    expect(
      salaryOnly.subtotalRows.map((row) => row[salaryOnly.headers.indexOf("2024-02-01")]),
    ).toEqual(["150.00", "140.00", "0.00"]);
    expect(book.totals[index("Daily Earnings (BDT)")]).toBe("290.00");
    expect(reportSheet(book).stickyRowsCount).toBe(4);
  });

  it("carries all 125 matching employees and totals beyond a 24-hour display", async () => {
    const { combinedWorkbook } = await import("@/lib/combined-workbook");
    const employees = Array.from({ length: 125 }, (_, i) => ({
      id: String(i),
      employee_code: String(i).padStart(4, "0"),
      full_name: `Worker ${i}`,
      designation: "Synthetic",
    }));
    const site = { name: "Synthetic Site Office" };
    const workbook = combinedWorkbook(
      site,
      "2025-02",
      "2025-02-03",
      employees,
      employees.map((employee) => ({
        id: employee.id,
        code: employee.employee_code,
        name: employee.full_name,
        teamId: null,
        days: [{ date: "2025-02-01", status: "present", regular: 480, additional: 0, overtime: 0 }],
      })),
      [],
    );
    expect(workbook.rows).toHaveLength(125);
    expect(workbook.rows.at(-1)?.slice(0, 3)).toEqual([125, "0124", "Worker 124"]);
    const hours = workbook.headers.indexOf("Actual Hours (min)");
    expect(workbook.totals[hours]).toBe(60000);
    expect(reportSheet(workbook).data.at(-1)?.[hours]).toMatchObject({
      value: 60000 / 1440,
      format: '[h]" hours"',
      fontWeight: "bold",
    });
  });
});
