import { reportSheet } from "../report-workbook";
import { unzipSync } from "fflate";

import {
  HISTORICAL_HEADERS,
  readHistoricalSheet,
  STRUCTURE_HEADERS,
  SYLHET_HISTORICAL_COLUMNS,
  type WorkbookCell,
  type HistoricalColumns,
} from "./import-preview";
import { parseMoney } from "./money";

const OFFICE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const MAX_WORKBOOK_BYTES = 16 * 1024 * 1024;
const MAX_XML = 48 * 1024 * 1024;
const MAX_ROWS = 20_000;
const MAX_COLUMNS = 256;

export async function downloadPayrollTemplate(mode: "structures" | "historical") {
  const { default: writeExcel } = await import("write-excel-file/browser");
  const historical = mode === "historical";
  const headers = historical
    ? [...HISTORICAL_HEADERS, ...Array.from({ length: 31 }, (_, index) => `Day ${index + 1}`)]
    : [...STRUCTURE_HEADERS];
  const instructions = [
    "SIMEX Site Office payroll",
    "Use one row per worker. Employee ID is preferred. Confirm matches that use a name only.",
    "Enter BDT amounts without currency symbols. Review duplicates and differences before confirming.",
    ...(historical
      ? [
          "Use one workbook per month and select that month when importing.",
          "Enter basic earnings after any absence adjustment in the source. Enter advances and other deductions separately.",
          "Enter daily hours where available. Review any unsupported formulas or missing totals.",
        ]
      : [
          "Enter the category and method. Enter a custom basis when the method is Custom.",
          "Enter basic salary, standard hours and salary days. Leave optional rates blank to use the derived rate or approved policy.",
          "Overtime Eligible is optional. Enter Yes or No from 2026-12-26 onward, or leave blank to keep the current setting.",
          "Enter the effective date as text in YYYY-MM-DD format. Review allowance frequency when importing.",
        ]),
  ];
  await writeExcel([
    reportSheet({ sheet: historical ? "Salary History" : "Salary Structures", headers, rows: [] }),
    {
      sheet: "Instructions",
      columns: [{ width: 116 }],
      data: instructions.map((line) => [line]),
    },
  ]).toFile(`simex-salary-${historical ? "history" : "structures"}-template.xlsx`);
}

function documentFrom(data: Uint8Array | undefined) {
  if (!data)
    throw new Error("A required worksheet is missing. Save a fresh .xlsx workbook and try again.");
  const xml = new TextDecoder().decode(data);
  if (/<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new Error("This Excel workbook is unsupported. Save it again as .xlsx.");
  const document = new DOMParser().parseFromString(xml, "application/xml");
  if (document.getElementsByTagName("parsererror").length)
    throw new Error("The Excel workbook appears damaged. Open and save a fresh copy in Excel.");
  return document;
}

function richText(element: Element) {
  return Array.from(element.querySelectorAll("t"), (node) => node.textContent ?? "").join("");
}

export type WorkbookScope = "attendance" | "salary" | "structures";

export function readPayrollWorkbook(bytes: Uint8Array, scope?: WorkbookScope) {
  if (bytes.byteLength > MAX_WORKBOOK_BYTES) throw new Error("Use an Excel workbook up to 16 MB.");
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b)
    throw new Error("This file is not a readable Excel workbook. Save it as .xlsx and try again.");
  let extracted = 0;
  const parts = unzipSync(bytes, {
    filter(file) {
      if (
        !/^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/.test(
          file.name,
        )
      )
        return false;
      extracted += file.originalSize;
      if (extracted > MAX_XML) throw new Error("The expanded workbook is too large.");
      return true;
    },
  });
  const workbook = documentFrom(parts["xl/workbook.xml"]);
  const relationships = documentFrom(parts["xl/_rels/workbook.xml.rels"]);
  const worksheetPaths = new Map<string, string>();
  for (const relation of relationships.querySelectorAll("Relationship")) {
    const target = relation.getAttribute("Target") ?? "";
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    if (
      relation.getAttribute("TargetMode") !== "External" &&
      /^xl\/worksheets\/[^/]+\.xml$/.test(path)
    )
      worksheetPaths.set(relation.getAttribute("Id") ?? "", path);
  }
  const strings = parts["xl/sharedStrings.xml"]
    ? Array.from(documentFrom(parts["xl/sharedStrings.xml"]).querySelectorAll("si"), richText)
    : [];
  const styles = parts["xl/styles.xml"] ? documentFrom(parts["xl/styles.xml"]) : null;
  const formats = new Map(
    Array.from(
      styles?.querySelectorAll("numFmt") ?? [],
      (entry) =>
        [Number(entry.getAttribute("numFmtId")), entry.getAttribute("formatCode") ?? ""] as const,
    ),
  );
  const cellFormats = Array.from(
    styles?.querySelectorAll("cellXfs > xf") ?? [],
    (entry) =>
      formats.get(Number(entry.getAttribute("numFmtId"))) ??
      (entry.getAttribute("numFmtId") === "46" ? "[h]:mm:ss" : ""),
  );
  const allSheets = Array.from(workbook.querySelectorAll("sheet"));
  const attendanceSheet = (name: string) => /^worker attendance(?:\b|[- ])/i.test(name);
  const salarySheet = (name: string) => /^salary count by day(?:\b|[- ])/i.test(name);
  const matches =
    scope === "attendance" ? attendanceSheet : scope === "salary" ? salarySheet : null;
  const legacy = !!matches && allSheets.some((sheet) => matches(sheet.getAttribute("name") ?? ""));
  const sheets = new Map<string, WorkbookCell[][]>();
  for (const sheet of allSheets) {
    const path = worksheetPaths.get(sheet.getAttributeNS(OFFICE_REL, "id") ?? "");
    const name = sheet.getAttribute("name");
    if (!path || !name) continue;
    const hidden = ["hidden", "veryHidden"].includes(sheet.getAttribute("state") ?? "");
    if (scope && (legacy ? !matches?.(name) : hidden)) continue;
    const grid: WorkbookCell[][] = [];
    for (const cell of documentFrom(parts[path]).querySelectorAll("c")) {
      const coordinate = /^([A-Z]{1,3})(\d{1,7})$/.exec(cell.getAttribute("r") ?? "");
      if (!coordinate) throw new Error("Invalid cell coordinates in the workbook.");
      const row = Number(coordinate[2]) - 1;
      const column =
        [...coordinate[1]!].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) -
        1;
      const formula = !!cell.querySelector("f");
      const type = cell.getAttribute("t");
      const raw = cell.querySelector("v")?.textContent ?? "";
      const formatting = cellFormats[Number(cell.getAttribute("s") ?? 0)] ?? "";
      let value =
        type === "inlineStr"
          ? richText(cell)
          : type === "s"
            ? (strings[Number(raw)] ?? null)
            : raw === "" || type === "e"
              ? null
              : type === null || type === "n"
                ? Number(raw)
                : raw;
      if (value === null && !formula && type !== "e") continue;
      if (row < 0 || row >= MAX_ROWS || column >= MAX_COLUMNS)
        throw new Error("The workbook exceeds the preview limits of 20,000 rows or 256 columns.");
      if (typeof value === "number" && Number.isInteger(value) && /^0{2,24}$/.test(formatting))
        value = String(value).padStart(formatting.length, "0");
      (grid[row] ??= [])[column] = {
        value,
        formula,
        error: type === "e",
        ...(/\[(?:h+|m+|s+)\]/i.test(formatting) ? { duration: true } : {}),
        ...(formatting.includes(" · Half day") ? { attendanceStatus: "half_day" as const } : {}),
      };
    }
    sheets.set(name, grid);
  }
  return sheets;
}

export function legacySalaryColumns(grid: WorkbookCell[][], exported = false): HistoricalColumns {
  const labels = (row: WorkbookCell[]) =>
    Array.from(row, (cell) =>
      String(cell?.value ?? "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " "),
    );
  const header = grid.findIndex((row) => {
    const cells = labels(row ?? []);
    return (
      (exported
        ? cells.includes("payroll status") && cells.includes("net payable (bdt)")
        : cells.includes("net payable salary") && cells.includes("net basic salary")) &&
      cells.includes("name")
    );
  });
  if (header < 0) throw new Error("Could not find the salary worksheet headings.");
  const cells = labels(grid[header]!);
  const column = (...names: string[]) => cells.findIndex((name) => names.includes(name));
  const optional = (name: keyof HistoricalColumns, ...headings: string[]) => {
    const index = column(...headings);
    return index === -1 ? {} : { [name]: index };
  };
  const dateColumns = grid[header]!.flatMap((cell, index) => {
    const value = cell?.value;
    return (typeof value === "number" && value >= 30000 && value < 100000) ||
      (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value))
      ? [index]
      : [];
  });
  if (
    !dateColumns.length ||
    dateColumns.length > 31 ||
    dateColumns.some((index, day) => index !== dateColumns[0]! + day)
  )
    throw new Error("Could not find consecutive daily salary columns.");
  return {
    firstRow: header + 1,
    serial: column("sl", "serial"),
    name: column("name"),
    basic: column("net basic salary", "basic earnings (bdt)"),
    gross: column("gross salary", "gross (bdt)"),
    net: column("net payable salary", "net payable (bdt)"),
    firstDay: dateColumns[0]!,
    dayCount: dateColumns.length,
    dailyBasis: "earnings",
    sourceMonth: (() => {
      const value = grid[header]![dateColumns[0]!]!.value;
      return typeof value === "number"
        ? new Date((value - 25569) * 86400000).toISOString().slice(0, 7)
        : String(value).slice(0, 7);
    })(),
    ...optional("category", "stuff", "staff", "category", "employee category"),
    ...optional("code", "employee id", "employee code"),
    ...optional("designation", "designation"),
    ...optional("totalHours", "total hours", "working hours"),
    ...optional("mobile", "mobile bill", "mobile allowance"),
    ...optional("food", "food", "food allowance"),
    ...optional("other", "other allowance", "other allowances"),
    ...optional("advance", "advance", "advance deduction"),
    ...optional("deductions", "deductions", "other deductions"),
    ...optional("overtime", "ot tk", "overtime earnings", "overtime earnings (bdt)"),
    ...optional("monthlyBasic", "basic salary", "monthly basic (bdt)"),
    ...optional("dailyRate", "daily wages", "daily rate (bdt)"),
    ...optional("hourlyRate", "hour rate", "hourly rate (bdt)"),
    ...optional("overtimeRate", "ot hour rate", "overtime rate (bdt)"),
    ...optional("workingDays", "working days"),
    ...optional("overtimeHours", "ot hour", "payable overtime (min)"),
  };
}

/** Reads historical payroll rows and checks the reference summary against each source sheet. */
export function previewSylhetWorkbook(sheets: ReadonlyMap<string, WorkbookCell[][]>) {
  const summary = sheets.get("Summary");
  const detail = sheets.get("Data") ?? [];
  const supplementaryByName = new Map<
    string,
    { line: number; designation: string; hours: unknown }[]
  >();
  for (let i = 6; i < detail.length; i++) {
    const row = detail[i];
    const name = String(row?.[2]?.value ?? "")
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase();
    if (!name || !/^\d+$/.test(String(row?.[0]?.value ?? ""))) continue;
    const entry = {
      line: i + 1,
      designation: String(row?.[3]?.value ?? ""),
      hours: row?.[37]?.value ?? null,
    };
    supplementaryByName.set(name, [...(supplementaryByName.get(name) ?? []), entry]);
  }

  return Object.entries(SYLHET_HISTORICAL_COLUMNS).map(([sheet, columns], index) => {
    const grid = sheets.get(sheet);
    const rows = readHistoricalSheet(grid ?? [], columns).map((row) => ({
      ...row,
      supplementary:
        supplementaryByName.get(row.name.trim().replace(/\s+/g, " ").toLowerCase()) ?? [],
    }));
    const sourceSummary = summary?.[5 + index]?.[2];
    const value = sourceSummary?.value;
    const expected =
      !sourceSummary?.error &&
      typeof value === "number" &&
      Number.isFinite(value) &&
      Math.abs(value) < 1e12
        ? parseMoney(value.toFixed(2))
        : null;
    const imported = rows.reduce((sum, row) => sum + (row.net ?? 0n), 0n);
    return {
      sheet,
      available: !!grid,
      rows,
      imported,
      expected,
      difference: expected === null ? null : imported - expected,
    };
  });
}
