import { reportSheet } from "../report-workbook";
import { punchMinutes } from "@/lib/reviewed-attendance";
import type { EmployeeMatch, WorkbookCell } from "./import-preview";
import { HISTORICAL_STATUSES, type HistoricalAttendanceRow } from "./historical-types";
import { parseMoney } from "./money";

export const HISTORY_FIELDS = {
  code: "Employee ID",
  name: "Employee Name",
  date: "Date",
  mi: "First Shift In",
  mo: "First Shift Out",
  ai: "Second Shift In",
  fo: "Second Shift Out",
  remarks: "Remarks",
  regular: "Regular Hours",
  additional: "Additional Hours",
  overtime: "Overtime Hours",
  status: "Attendance Status",
  reference: "Monthly Payable (BDT)",
} as const;

type Column = keyof typeof HISTORY_FIELDS;
type Layout = "daily" | "matrix";
export type HistoryMapping = Partial<Record<Column, number>>;
export type HistoryDraft = { key: string; line: number; unclassifiedHours?: string } & Record<
  Column,
  string
>;
type Grid = readonly (readonly WorkbookCell[])[];
const aliases: Record<Column, string[]> = {
  code: ["employee id", "employee code", "worker id", "staff id", "code"],
  name: ["employee name", "name", "worker name", "full name"],
  date: ["date", "work date", "attendance date"],
  mi: ["first shift in", "morning in", "first shift check in"],
  mo: ["first shift out", "morning out", "first shift checkout", "first shift check out"],
  ai: ["second shift in", "afternoon in", "second shift check in"],
  fo: ["second shift out", "final out", "second shift checkout", "second shift check out"],
  remarks: ["remarks", "notes", "reason"],
  regular: ["regular hours", "working hours", "worked hours", "hours"],
  additional: ["additional hours", "extra hours"],
  overtime: ["overtime hours", "overtime", "ot hours", "ot hour"],
  status: ["attendance status", "status"],
  reference: ["monthly payable bdt", "monthly payable", "net payable salary", "net payable"],
};

export const historyKey = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
const headerKey = (value: string) => historyKey(value.replace(/[^\p{L}\p{N} ]/gu, " "));
const cellText = (cell?: WorkbookCell) =>
  cell?.error || (cell?.formula && cell.value == null)
    ? "Unreadable Excel value"
    : String(cell?.value ?? "").trim();

export function historyDate(text: string): string {
  const value = text.trim();
  const local = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(value);
  const iso = local
    ? `${local[3]}-${local[2]?.padStart(2, "0")}-${local[1]?.padStart(2, "0")}`
    : value;
  if (/^\d{5}$/.test(iso) && Number(iso) >= 30_000 && Number(iso) < 100_000)
    return new Date((Number(iso) - 25_569) * 86_400_000).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : "";
}

export function historyMapping(header: readonly WorkbookCell[]): HistoryMapping {
  const values = Array.from(header, (cell) => headerKey(cellText(cell)));
  const mapping: HistoryMapping = {};
  for (const key of Object.keys(aliases) as Column[]) {
    const index = values.findIndex((cell) => aliases[key].includes(cell));
    if (index !== -1) mapping[key] = index;
  }
  return mapping;
}

export function detectHistoryLayout(grid: Grid, month: string) {
  let best = { header: 1, layout: "daily" as Layout, score: 0 };
  grid.slice(0, 40).forEach((row, index) => {
    const mapping = historyMapping(row);
    if (mapping.code === undefined && mapping.name === undefined) return;
    const dateCount = row.filter((cell) =>
      historyDate(cellText(cell)).startsWith(`${month}-`),
    ).length;
    const layout = dateCount ? "matrix" : "daily";
    const score = dateCount || (mapping.date !== undefined ? 1 : 0);
    if (score > best.score) best = { header: index + 1, layout, score };
  });
  return best;
}

export function historyHours(value: string) {
  const clock = /^(\d{1,2}):([0-5]\d)$/.exec(value);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  if (!/^\d+(?:\.\d+)?$/.test(value) || Number(value) > 24) return NaN;
  return Math.round(Number(value) * 60);
}

function statusValue(value: string) {
  const normalized = historyKey(value).replace(/[\s-]+/g, "_");
  const short: Record<string, string> = {
    p: "present",
    h: "half_day",
    a: "absent",
    l: "leave",
    hd: "holiday",
    r: "rest_day",
    off: "rest_day",
  };
  return short[normalized] ?? normalized;
}

export function readAttendanceDrafts(
  grid: Grid,
  header: number,
  mapping: HistoryMapping,
  month: string,
  layout: Layout,
  regularCap: string,
): HistoryDraft[] {
  if (!Number.isInteger(header) || header < 1 || !grid[header - 1])
    throw new Error("Choose the row containing the column headings.");
  if (mapping.code === undefined && mapping.name === undefined)
    throw new Error("Match the employee ID or name column.");
  const days = grid[header - 1]!.flatMap((cell, index) => {
    const date = historyDate(cellText(cell));
    return date.startsWith(`${month}-`) ? [{ index, date }] : [];
  });
  const cap = regularCap ? historyHours(regularCap) : null;
  if (layout === "matrix" && !days.length)
    throw new Error("The header row has no date columns for this month.");
  if (layout === "matrix" && cap !== null && (!Number.isFinite(cap) || cap < 1 || cap > 1440))
    throw new Error("Enter regular hours between 1 minute and 24 hours.");
  if (
    layout === "daily" &&
    (mapping.date === undefined ||
      (mapping.regular === undefined &&
        mapping.additional === undefined &&
        mapping.overtime === undefined &&
        mapping.status === undefined &&
        mapping.mi === undefined &&
        mapping.ai === undefined))
  )
    throw new Error("Match the date and the shift times, hours, or status columns.");
  const rows: HistoryDraft[] = [];
  grid.slice(header).forEach((row, index) => {
    if (!row.some((cell) => cellText(cell))) return;
    const line = header + index + 1;
    const columns = Object.fromEntries(
      (Object.keys(HISTORY_FIELDS) as Column[]).map((key) => [
        key,
        cellText(row[mapping[key] ?? -1]),
      ]),
    ) as Record<Column, string>;
    if (/^(total|subtotal|grand total)\b/i.test(columns.name)) return;
    if (!columns.code && !columns.name) {
      if (layout === "matrix" || !columns.date) return;
    }
    if (layout === "daily") {
      rows.push({
        ...columns,
        date: historyDate(columns.date) || columns.date,
        line,
        key: String(line),
      });
      return;
    }
    for (const { index: column, date } of days) {
      const cell = row[column];
      const value =
        cell?.duration && typeof cell.value === "number" ? String(cell.value * 24) : cellText(cell);
      if (!value) continue;
      const minutes = historyHours(value);
      const split = cap !== null && minutes >= 0 && minutes <= 1440 && minutes > cap;
      rows.push({
        ...columns,
        line,
        key: `${line}:${column}`,
        date,
        regular: split ? String(cap / 60) : cap === null && minutes > 0 ? "" : value,
        ...(cap === null && minutes > 0 ? { unclassifiedHours: value } : {}),
        additional: split ? String((minutes - cap) / 60) : "",
        overtime: "",
        status: cell?.attendanceStatus ?? (Number.isFinite(minutes) ? "" : statusValue(value)),
      });
      if (
        !Number.isFinite(minutes) &&
        HISTORICAL_STATUSES.includes(rows.at(-1)!.status as HistoricalAttendanceRow["status"])
      )
        rows.at(-1)!.regular = "";
    }
  });
  return rows;
}

export function workbookPunch(value: string) {
  if (!value) return null;
  if (/^0(?:\.\d+)?$/.test(value)) return Math.round(Number(value) * 1440);
  const match = /^(\d{1,2}):([0-5]\d)(?::00)?\s*(am|pm)?$/i.exec(value);
  if (!match) return NaN;
  const hour = Number(match[1]);
  const meridiem = match[3]?.toLowerCase();
  if (meridiem ? hour < 1 || hour > 12 : hour > 23) return NaN;
  return (meridiem ? (hour % 12) + (meridiem === "pm" ? 12 : 0) : hour) * 60 + Number(match[2]);
}

export function reviewAttendanceDrafts(
  drafts: HistoryDraft[],
  roster: EmployeeMatch[],
  month: string,
  today?: string,
) {
  const index = (key: "code" | "name") => {
    const lookup = new Map<string, EmployeeMatch[]>();
    for (const item of roster) {
      const value = historyKey(item[key]);
      if (value) lookup.set(value, [...(lookup.get(value) ?? []), item]);
    }
    return lookup;
  };
  const codes = index("code");
  const names = index("name");
  return drafts.map((draft) => {
    const matches = draft.code
      ? codes.get(historyKey(draft.code))
      : names.get(historyKey(draft.name));
    const person = matches?.length === 1 ? matches[0] : undefined;
    const date = historyDate(draft.date);
    const [workbookRegular = 0, additionalMinutes = 0, overtimeMinutes = 0] = [
      draft.regular,
      draft.additional,
      draft.overtime,
    ].map((value) => (value ? historyHours(value) : 0));
    const punches =
      draft.mi || draft.mo || draft.ai || draft.fo
        ? {
            mi: workbookPunch(draft.mi),
            mo: workbookPunch(draft.mo),
            ai: workbookPunch(draft.ai),
            fo: workbookPunch(draft.fo),
          }
        : null;
    const minutes = punches ? punchMinutes(punches) : null;
    const regularMinutes = minutes ?? workbookRegular;
    const total = regularMinutes + additionalMinutes + overtimeMinutes;
    const status = statusValue(draft.status) || (total > 0 ? "present" : "");
    const issues: string[] = [];
    if (today && date && date >= today)
      issues.push("Import only completed dates before today in Bangladesh.");
    else if (!date.startsWith(`${month}-`)) issues.push("Use a date in the selected month.");
    if (draft.unclassifiedHours && !draft.regular && !draft.additional && !draft.overtime)
      issues.push(`Classify the recorded ${draft.unclassifiedHours} hours before importing.`);
    if (total === 0 && !draft.status && (draft.regular || draft.additional || draft.overtime))
      issues.push("Zero hours was recorded. Choose an explicit attendance status.");
    if (!Number.isFinite(total) || total > 1440)
      issues.push("Enter nonnegative hours totaling at most 24 per day.");
    if (punches && (minutes === null || draft.regular || draft.additional || draft.overtime))
      issues.push("Enter complete shift times or working hours, without combining the two.");
    if (draft.remarks.length > 500) issues.push("Remarks must be 500 characters or fewer.");
    if (!punches && !draft.regular && !draft.additional && !draft.overtime && !draft.status)
      issues.push("Enter hours or an attendance status.");
    if (
      !HISTORICAL_STATUSES.includes(status as HistoricalAttendanceRow["status"]) ||
      total > 0 !== (status === "present" || status === "half_day")
    )
      issues.push("Check the attendance status against the hours entered.");
    let reference: string | null = null;
    if (draft.reference) {
      try {
        const value = Number(draft.reference);
        if (!/^\d+(?:\.\d+)?$/.test(draft.reference) || !Number.isFinite(value) || value >= 1e12)
          throw new Error();
        // Formula caches may carry fractional poisha. Keep the workbook display precision.
        reference = parseMoney(value.toFixed(2)).toString();
      } catch {
        issues.push("Enter a valid nonnegative monthly payable amount.");
      }
    }
    return {
      draft,
      person,
      issues,
      row:
        person && !issues.length
          ? {
              employeeId: person.id,
              date,
              regularMinutes,
              additionalMinutes,
              overtimeMinutes,
              status: status as HistoricalAttendanceRow["status"],
              reference,
              ...(punches ? { punches } : {}),
              ...(draft.remarks ? { remarks: draft.remarks } : {}),
            }
          : null,
    };
  });
}

export async function downloadAttendanceTemplate() {
  const { default: writeExcel } = await import("write-excel-file/browser");
  const headings = Object.values(HISTORY_FIELDS);
  await writeExcel([
    reportSheet({ sheet: "Daily Attendance", headers: headings, rows: [] }),
    {
      sheet: "Instructions",
      columns: [{ width: 108 }],
      data: [
        ["Use one row per employee and day. Enter the employee ID where available."],
        [
          "Enter dates as YYYY-MM-DD. Use shift times such as 7:00 AM or enter separate regular, additional, and overtime hours.",
        ],
        ["Optional statuses: Present, Half day, Absent, Leave, Holiday, Rest day."],
        [
          "Optional comparison: enter the employee’s final monthly payable in BDT. Use the same amount if repeated.",
        ],
        [
          "The importer also accepts worksheets where each date is a separate column, as in the Sylhet workbook.",
        ],
      ],
    },
  ]).toFile("simex-historical-attendance-template.xlsx");
}
