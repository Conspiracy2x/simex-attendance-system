import { parseMoney, type Money } from "./money";

export interface WorkbookCell {
  value: string | number | null;
  formula?: boolean;
  error?: boolean;
  duration?: boolean;
  attendanceStatus?: "half_day";
}

export interface HistoricalColumns {
  firstRow: number;
  name: number;
  code?: number;
  designation?: number;
  totalHours?: number;
  basic: number;
  gross: number;
  net: number;
  food?: number;
  mobile?: number;
  other?: number;
  advance?: number;
  absence?: number;
  deductions?: number;
  firstDay?: number;
  dayCount?: number;
  dailyBasis?: "earnings";
  sourceMonth?: string;
  category?: number;
  overtime?: number;
  monthlyBasic?: number;
  dailyRate?: number;
  hourlyRate?: number;
  overtimeRate?: number;
  workingDays?: number;
  overtimeHours?: number;
  /** The reference sheets use columns with headers on two rows. */
  serial?: number;
}

export const SYLHET_HISTORICAL_COLUMNS: Record<"Staff" | "Opt." | "Worker", HistoricalColumns> = {
  Staff: {
    firstRow: 6,
    serial: 0,
    name: 1,
    designation: 2,
    absence: 7,
    firstDay: 9,
    dayCount: 30,
    totalHours: 39,
    basic: 40,
    food: 41,
    mobile: 42,
    other: 43,
    gross: 44,
    advance: 45,
    net: 46,
  },
  "Opt.": {
    firstRow: 6,
    serial: 0,
    name: 1,
    designation: 2,
    firstDay: 5,
    dayCount: 30,
    totalHours: 35,
    basic: 36,
    food: 37,
    other: 38,
    gross: 39,
    advance: 40,
    net: 41,
  },
  Worker: {
    firstRow: 6,
    serial: 0,
    name: 1,
    designation: 2,
    firstDay: 5,
    dayCount: 30,
    totalHours: 35,
    basic: 36,
    food: 37,
    other: 38,
    gross: 39,
    advance: 40,
    net: 41,
  },
};

export interface EmployeeMatch {
  id: string;
  code: string;
  name: string;
  staffType?: string | null;
}

function normalize(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function matchPayrollImport(
  rows: readonly { code: string; name: string; confirmation?: string }[],
  employees: readonly EmployeeMatch[],
) {
  const byCode = new Map<string, EmployeeMatch[]>();
  const byName = new Map<string, EmployeeMatch[]>();
  const byId = new Map(employees.map((employee) => [employee.id, employee]));
  for (const employee of employees) {
    for (const [map, key] of [
      [byCode, normalize(employee.code)],
      [byName, normalize(employee.name)],
    ] as const) {
      if (!key) continue;
      const matches = map.get(key);
      if (matches) matches.push(employee);
      else map.set(key, [employee]);
    }
  }
  const used = new Set<string>();
  return rows.map((row) => {
    const codes = byCode.get(normalize(row.code)) ?? [];
    const names = byName.get(normalize(row.name)) ?? [];
    const matched = row.confirmation
      ? byId.get(row.confirmation)
      : codes.length === 1
        ? codes[0]
        : undefined;
    const duplicate = !!matched && used.has(matched.id);
    if (matched) used.add(matched.id);
    return { matched: matched ?? null, suggestions: codes.length ? codes : names, duplicate };
  });
}

function asMoney(value: string | number): Money {
  // XLSX formula caches often contain sub-poisha precision. Keep the documented
  // workbook display precision for comparison, and retain the original cells as evidence.
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Math.abs(value) >= 1e12)
      throw new Error("Invalid cached currency value.");
    return parseMoney(value.toFixed(2));
  }
  return parseMoney(value);
}

export function readHistoricalSheet(
  grid: readonly (readonly WorkbookCell[])[],
  columns: HistoricalColumns,
) {
  return grid.slice(columns.firstRow).flatMap((row, index) => {
    const name = String(row[columns.name]?.value ?? "").trim();
    const code = columns.code === undefined ? "" : String(row[columns.code]?.value ?? "").trim();
    const serial = columns.serial === undefined ? undefined : row[columns.serial]?.value;
    if (
      (!name && !code) ||
      (!code && /^(?:sub ?total|grand total|totals?)(?:\b|$)/i.test(name)) ||
      (columns.serial !== undefined && !/^\d+$/.test(String(serial ?? "")))
    )
      return [];
    const issues: string[] = [];
    const read = (column: number | undefined, label: string, required: boolean) => {
      if (column === undefined) return null;
      const cell = row[column];
      if (cell?.error || (cell?.formula && (cell.value === null || cell.value === ""))) {
        issues.push(`${label}: formula has no usable cached value.`);
        return null;
      }
      if (cell?.value === null || cell?.value === undefined || cell.value === "") {
        if (required) issues.push(`${label}: value is required.`);
        return null;
      }
      return cell.value;
    };
    const amount = (column: number | undefined, label: string, required = false) => {
      const value = read(column, label, required);
      if (value === null) return null;
      try {
        return asMoney(value);
      } catch {
        issues.push(`${label}: invalid BDT amount.`);
        return null;
      }
    };
    const hours = (column: number | undefined, label: string, required = false) => {
      const value = read(column, label, required);
      if (value === null) return null;
      const parsed = /^\d+(?:\.\d+)?$/.test(String(value).trim())
        ? Number(value) * (column !== undefined && row[column]?.duration ? 24 : 1)
        : NaN;
      if (Number.isFinite(parsed) && parsed <= 744) return parsed;
      issues.push(`${label}: invalid hours.`);
      return null;
    };
    const basic = amount(columns.basic, "Basic earnings", true);
    const food = amount(columns.food, "Food allowance");
    const mobile = amount(columns.mobile, "Mobile allowance");
    const other = amount(columns.other, "Other allowance");
    const absence = amount(columns.absence, "Absence deduction");
    const advance = amount(columns.advance, "Salary advance");
    const gross = amount(columns.gross, "Gross", true);
    const deductions = amount(columns.deductions, "Other deductions");
    const net = amount(columns.net, "Net payable", true);
    const totalHours = hours(columns.totalHours, "Total hours");
    const overtime = amount(columns.overtime, "Overtime earnings");
    const dailyEarnings =
      columns.dailyBasis === "earnings" && columns.firstDay !== undefined
        ? Array.from({ length: columns.dayCount ?? 0 }, (_, i) =>
            amount(columns.firstDay! + i, `Day ${i + 1} earnings`),
          )
        : null;
    const dailyHours =
      columns.firstDay === undefined || columns.dailyBasis === "earnings"
        ? []
        : Array.from({ length: columns.dayCount ?? 0 }, (_, i) =>
            hours(columns.firstDay! + i, `Day ${i + 1}`),
          );
    // In the Staff tab the imported basic already includes the absence deduction.
    const grossDifference =
      gross === null || basic === null
        ? null
        : gross - (basic + (overtime ?? 0n) + (food ?? 0n) + (mobile ?? 0n) + (other ?? 0n));
    const netDifference =
      gross === null || net === null ? null : net - (gross - (advance ?? 0n) - (deductions ?? 0n));
    if (grossDifference !== null && (grossDifference > 1n || grossDifference < -1n))
      issues.push("Gross differs from the listed earnings and allowances.");
    if (netDifference !== null && (netDifference > 1n || netDifference < -1n))
      issues.push("Net payable differs from gross less the listed deductions and advance.");
    if (
      totalHours !== null &&
      dailyHours.some((value) => value !== null) &&
      Math.abs(totalHours - dailyHours.reduce<number>((sum, hour) => sum + (hour ?? 0), 0)) > 0.01
    )
      issues.push("Total hours differs from the listed daily hours.");
    return [
      {
        line: columns.firstRow + index + 1,
        name,
        code,
        designation:
          columns.designation === undefined ? "" : String(row[columns.designation]?.value ?? ""),
        category:
          columns.category === undefined
            ? null
            : normalize(String(row[columns.category]?.value ?? "")) || null,
        basic,
        food,
        mobile,
        other,
        absence,
        deductions,
        advance,
        gross,
        net,
        totalHours,
        dailyHours,
        dailyEarnings,
        overtime,
        monthlyBasic: amount(columns.monthlyBasic, "Monthly basic"),
        dailyRate: amount(columns.dailyRate, "Daily rate"),
        hourlyRate: amount(columns.hourlyRate, "Hourly rate"),
        overtimeRate: amount(columns.overtimeRate, "Overtime rate"),
        workingDays: hours(columns.workingDays, "Working days"),
        overtimeHours: hours(columns.overtimeHours, "Overtime hours"),
        grossDifference,
        netDifference,
        issues,
      },
    ];
  });
}

export const STRUCTURE_HEADERS = [
  "Employee ID",
  "Name",
  "Category",
  "Method",
  "Custom basis",
  "Monthly Basic",
  "Monthly Hours",
  "Monthly Salary Days",
  "Daily Hours",
  "Hourly Rate",
  "Daily Rate",
  "Overtime Rate",
  "Food Allowance",
  "Mobile Allowance",
  "Other Allowance",
  "Effective Date",
  "Overtime Eligible",
] as const;

export const HISTORICAL_HEADERS = [
  "Employee ID",
  "Name",
  "Designation",
  "Total Hours",
  "Basic Earnings",
  "Food Allowance",
  "Mobile Allowance",
  "Other Allowance",
  "Advance Deduction",
  "Other Deductions",
  "Gross",
  "Net Payable",
] as const;

export const STANDARD_HISTORICAL_COLUMNS: HistoricalColumns = {
  firstRow: 1,
  code: 0,
  name: 1,
  designation: 2,
  totalHours: 3,
  basic: 4,
  food: 5,
  mobile: 6,
  other: 7,
  advance: 8,
  deductions: 9,
  gross: 10,
  net: 11,
  firstDay: 12,
  dayCount: 31,
};

export function readSalaryStructures(
  grid: readonly (readonly WorkbookCell[])[],
  layout?: Partial<Record<(typeof STRUCTURE_HEADERS)[number], number>>,
  defaultEffectiveDate = "",
) {
  const header = (grid[0] ?? []).map((cell) => normalize(String(cell?.value ?? "")));
  const indexes = new Map(
    STRUCTURE_HEADERS.map((label) => {
      const aliases =
        label === "Monthly Basic"
          ? ["monthly basic salary"]
          : label === "Monthly Hours"
            ? ["standard monthly working hours"]
            : [];
      return [
        label,
        layout?.[label] ??
          header.findIndex((value) => value === normalize(label) || aliases.includes(value)),
      ] as const;
    }),
  );
  return grid.slice(1).flatMap((row, index) => {
    if (
      !row.some(
        (cell) => cell?.formula || cell?.error || (cell?.value !== null && cell?.value !== ""),
      )
    )
      return [];
    const issues: string[] = [];
    const read = (label: (typeof STRUCTURE_HEADERS)[number], required = false) => {
      const cell = row[indexes.get(label) ?? -1];
      const value = cell?.value;
      if (cell?.error || (cell?.formula && (value === null || value === ""))) {
        issues.push(`${label}: formula has no usable cached value.`);
        return "";
      }
      const text = String(value ?? "").trim();
      if (required && !text) issues.push(`${label}: value is required.`);
      return text;
    };
    const money = (label: (typeof STRUCTURE_HEADERS)[number], required = false) => {
      const value = read(label, required);
      if (!value) return null;
      try {
        const amount = parseMoney(value);
        if (amount >= 0n) return amount;
      } catch {
        /* Report the same validation message for negative or malformed amounts. */
      }
      issues.push(`${label}: enter a nonnegative BDT amount.`);
      return null;
    };
    const quantity = (label: (typeof STRUCTURE_HEADERS)[number], units: number, max: number) => {
      const value = read(label, true);
      if (!value) return null;
      const number = Number(value) * units;
      if (
        /^\d+(?:\.\d+)?$/.test(value) &&
        Number.isSafeInteger(number) &&
        number > 0 &&
        number <= max
      )
        return number;
      issues.push(`${label}: invalid working time or day count.`);
      return null;
    };
    const code = read("Employee ID");
    const name = read("Name");
    if (!code && !name) issues.push("Enter an employee ID or name.");
    const category = normalize(read("Category", true));
    const method = normalize(read("Method", true));
    const customBasis = normalize(read("Custom basis", method === "custom"));
    if (category && !["staff", "operator", "helper", "worker", "custom"].includes(category))
      issues.push("Unknown salary category.");
    if (method && !["monthly", "hourly", "daily", "custom"].includes(method))
      issues.push("Unknown calculation method.");
    if (customBasis && !["monthly", "hourly", "daily"].includes(customBasis))
      issues.push("Unknown custom calculation basis.");
    const effectiveDate = read("Effective Date", !defaultEffectiveDate) || defaultEffectiveDate;
    const eligible = normalize(read("Overtime Eligible"));
    if (eligible && !["yes", "no", "true", "false"].includes(eligible))
      issues.push(
        "Overtime Eligible: enter Yes or No, or leave blank to keep the current setting.",
      );
    if (eligible && effectiveDate && effectiveDate < "2026-12-26")
      issues.push("Overtime eligibility can take effect from December 26, 2026.");
    const date = new Date(`${effectiveDate}T00:00:00Z`);
    if (
      effectiveDate &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) ||
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== effectiveDate)
    )
      issues.push("Effective Date must be a valid ISO date stored as text (YYYY-MM-DD).");
    return [
      {
        line: index + 2,
        code,
        name,
        category,
        method,
        customBasis,
        effectiveDate,
        monthlyBasic: money("Monthly Basic", true),
        overtimeEligible: eligible ? ["yes", "true"].includes(eligible) : null,
        monthlyMinutes: quantity("Monthly Hours", 60, 44640),
        salaryDays: quantity("Monthly Salary Days", 1, 31),
        standardDailyMinutes: quantity("Daily Hours", 60, 1440),
        hourlyRate: money("Hourly Rate"),
        dailyRate: money("Daily Rate"),
        overtimeRate: money("Overtime Rate"),
        food: money("Food Allowance"),
        mobile: money("Mobile Allowance"),
        other: money("Other Allowance"),
        issues,
      },
    ];
  });
}
