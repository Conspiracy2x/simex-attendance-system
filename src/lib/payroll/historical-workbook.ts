import {
  employeeShiftPolicy,
  fixedPayMinutes,
  fixedPayPunches,
  type EmployeeWorkPolicy,
} from "../employee-work-policy";
import { detectRecordedShift, resolveShiftTimeline } from "../site-shifts";
import { DEFAULT_POLICY, type Policy } from "../attendance-rules";
import { manualWorkMinutes } from "../manual-work-minutes";
import { reportSheet } from "../report-workbook";
import { workbookShiftSpan } from "@/lib/reviewed-attendance";
import type { EmployeeMatch, WorkbookCell } from "./import-preview";
import {
  HISTORICAL_STATUSES,
  type HistoricalWorkbookRow,
  type HistoricalImportMode,
} from "./historical-types";
import { parseMoney } from "./money";

export const HISTORY_FIELDS = {
  code: "Employee ID",
  name: "Employee Name",
  date: "Work Date",
  shift: "Shift Type",
  exception: "Policy Exception Reason",
  mi: "First Shift In",
  mo: "First Shift Out",
  ai: "Second Shift In",
  fo: "Second Shift Out",
  remarks: "Remarks",
  regular: "Regular Hours",
  additional: "Additional Hours",
  overtime: "Overtime Hours",
  total: "Total Working Hours",
  breaks: "Break (minutes)",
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
  shift: ["shift type", "shift", "work shift"],
  exception: ["policy exception reason", "exception reason"],
  mi: [
    "first shift in",
    "morning in",
    "first shift check in",
    "check in",
    "shift start",
    "actual start",
    "actual start time",
  ],
  mo: [
    "first shift out",
    "morning out",
    "first shift checkout",
    "first shift check out",
    "checkout",
    "check out",
    "shift end",
    "actual end",
    "actual end time",
  ],
  ai: ["second shift in", "afternoon in", "second shift check in"],
  fo: ["second shift out", "final out", "second shift checkout", "second shift check out"],
  remarks: ["remarks", "notes", "reason"],
  regular: ["regular hours", "regular working hours"],
  total: [
    "total working hours",
    "total worked hours",
    "working hours",
    "worked hours",
    "total hours",
    "hours",
  ],
  breaks: ["break minutes", "break duration minutes", "break duration", "break"],
  additional: ["additional hours", "additional working hours", "extra hours"],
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
        mapping.total === undefined &&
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
      (Object.keys(HISTORY_FIELDS) as Column[]).map((key) => {
        const cell = row[mapping[key] ?? -1];
        // Excel elapsed-time cells are stored as fractions of a day.
        const scale = key === "breaks" ? 1440 : 24;
        return [
          key,
          ["regular", "additional", "overtime", "total", "breaks"].includes(key) &&
          cell?.duration &&
          !cell.error &&
          typeof cell.value === "number"
            ? String((Math.round(cell.value * 1440) * scale) / 1440)
            : cellText(cell),
        ];
      }),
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
        total: "",
        breaks: "",
        status: cell?.attendanceStatus ?? (Number.isFinite(minutes) ? "" : statusValue(value)),
      });
      if (
        !Number.isFinite(minutes) &&
        HISTORICAL_STATUSES.includes(rows.at(-1)!.status as HistoricalWorkbookRow["status"])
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
  importMode?: HistoricalImportMode,
  policyOn: (date: string) => Policy = () => DEFAULT_POLICY,
  workOn: (employeeId: string, date: string) => EmployeeWorkPolicy | undefined = () => undefined,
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
    const shiftValue = historyKey(draft.shift || "");
    const proposedNight = !shiftValue && /\bnight[ -]?shift\b/i.test(draft.remarks);
    const explicitShift = ["night", "night shift", "night-shift"].includes(shiftValue)
      ? "night"
      : ["day", "day shift", "day-shift"].includes(shiftValue)
        ? "day"
        : undefined;
    const duration = (value: string) => (value ? historyHours(value) : null);
    const regular = duration(draft.regular);
    const additional = duration(draft.additional);
    const overtime = duration(draft.overtime);
    const suppliedTotal = duration(draft.total);
    const suppliedBreak = draft.breaks
      ? /^\d+$/.test(draft.breaks)
        ? Number(draft.breaks)
        : draft.breaks.includes(":")
          ? historyHours(draft.breaks)
          : NaN
      : null;
    const hasSplit = regular !== null || additional !== null || overtime !== null;
    const splitTotal = (regular ?? 0) + (additional ?? 0) + (overtime ?? 0);
    const punches =
      draft.mi || draft.mo || draft.ai || draft.fo
        ? {
            mi: workbookPunch(draft.mi),
            mo: workbookPunch(draft.mo),
            ai: workbookPunch(draft.ai),
            fo: workbookPunch(draft.fo),
          }
        : null;
    const policy = policyOn(date);
    const work = person ? workOn(person.id, date) : undefined;
    const effective = (shift: "day" | "night") => employeeShiftPolicy(policy, shift, work);
    const detected = detectRecordedShift(policy, punches, explicitShift, proposedNight, effective);
    const fixedPay = work?.method === "fixed_pay";
    const shiftType =
      detected.shift ??
      (fixedPay ? (explicitShift ?? (proposedNight ? "night" : undefined)) : undefined);
    const actual = fixedPay && punches ? fixedPayPunches(punches, suppliedBreak) : null;
    const schedule = shiftType ? effective(shiftType) : null;
    const spanPunches =
      (schedule?.breakPaid ||
        (shiftType === "day" &&
          punches?.mi != null &&
          punches.fo != null &&
          punches.fo < punches.mi)) &&
      punches?.mi != null &&
      punches.fo != null &&
      punches.mo === null &&
      punches.ai === null
        ? { ...punches, mo: punches.fo, fo: null }
        : punches;
    const span = spanPunches ? workbookShiftSpan(spanPunches) : null;
    const paid =
      schedule?.breakPaid && punches && shiftType
        ? manualWorkMinutes(
            { ...resolveShiftTimeline(punches, shiftType), oi: null, oo: null },
            schedule,
            suppliedBreak,
            true,
          )
        : null;
    const worked = paid
      ? paid.regularMinutes + paid.additionalMinutes + paid.overtimeMinutes
      : span
        ? span.elapsed - Math.max(span.gap, suppliedBreak ?? 0)
        : null;
    const total = hasSplit ? splitTotal : (suppliedTotal ?? worked ?? 0);
    const enoughHours =
      suppliedTotal !== null || (regular !== null && (additional !== null || overtime !== null));
    const implied =
      span && enoughHours && Number.isInteger(total) && total > 0 ? span.elapsed - total : null;
    const breakSuggestion =
      !fixedPay &&
      importMode === "use_hours" &&
      schedule &&
      !schedule.breakPaid &&
      suppliedBreak === null &&
      span &&
      implied !== null &&
      implied >= span.gap &&
      implied < 1440 &&
      (!hasSplit || suppliedTotal === null || suppliedTotal === splitTotal)
        ? implied
        : null;
    const status =
      statusValue(draft.status) ||
      (total > 0 ||
      (fixedPay &&
        (actual?.hasPunch ||
          (draft.unclassifiedHours && historyHours(draft.unclassifiedHours) > 0)))
        ? "present"
        : "");
    const expectedPayable = fixedPayMinutes(status);
    const issues: string[] = [];
    const specialHours =
      importMode === "use_hours" &&
      (work?.method === "fixed" || work?.method === "recorded") &&
      hasSplit;
    if (specialHours && worked !== null && splitTotal > worked)
      issues.push(
        "Supplied payable hours exceed the attendance span and do not match the recorded times.",
      );
    if (
      !fixedPay &&
      importMode &&
      detected.issue &&
      (punches || status === "present" || status === "half_day")
    )
      issues.push(detected.issue);
    if (
      shiftValue &&
      !["day", "day shift", "day-shift", "night", "night shift", "night-shift"].includes(shiftValue)
    )
      issues.push("Choose Day Shift or Night Shift.");
    if (draft.exception && (draft.exception.length < 5 || draft.exception.length > 500))
      issues.push("Enter a policy exception reason of 5 to 500 characters.");
    if (today && date && date >= today)
      issues.push("Import only completed dates before today in Bangladesh.");
    else if (!date.startsWith(`${month}-`)) issues.push("Use a date in the selected month.");
    if (!fixedPay && draft.unclassifiedHours && !hasSplit)
      issues.push(`Classify the recorded ${draft.unclassifiedHours} hours before importing.`);
    if (total === 0 && !draft.status && (hasSplit || suppliedTotal !== null))
      issues.push("Zero hours was recorded. Choose an explicit attendance status.");
    if (
      [regular, additional, overtime, suppliedTotal, total].some(
        (value) => value !== null && (!Number.isFinite(value) || value < 0 || value > 1440),
      )
    )
      issues.push("Enter nonnegative hours totaling at most 24 per day.");
    if (
      suppliedBreak !== null &&
      (!Number.isInteger(suppliedBreak) || suppliedBreak < 0 || suppliedBreak >= 1440)
    )
      issues.push("Enter the break as whole minutes or hours and minutes.");
    if (fixedPay) {
      if (actual?.invalid || (punches && !actual?.hasPunch))
        issues.push("Check the order and duration of the recorded punches and break.");
      if (
        (regular !== null && regular !== expectedPayable) ||
        (additional !== null && additional !== 0) ||
        (suppliedTotal !== null && suppliedTotal !== expectedPayable + (overtime ?? 0)) ||
        (draft.unclassifiedHours && historyHours(draft.unclassifiedHours) !== expectedPayable) ||
        (!expectedPayable && (actual?.hasPunch || (overtime ?? 0) > 0)) ||
        (actual?.minutes != null && (overtime ?? 0) > actual.minutes)
      )
        issues.push(
          "Fixed monthly salary uses 8 payable hours for Present and 4 for Half day. Enter overtime separately for approval.",
        );
    } else if (punches && !span)
      issues.push(
        "Enter complete shift pairs with different start and end times within a 24-hour span.",
      );
    else if (worked !== null && worked <= 0)
      issues.push("The break must leave some working time between the shift punches.");
    else if (worked !== null && (hasSplit || suppliedTotal !== null) && total > worked)
      issues.push(
        "Supplied payable hours exceed the attendance span and do not match the recorded times.",
      );
    else if (
      (hasSplit && suppliedTotal !== null && splitTotal !== suppliedTotal) ||
      (!(draft.exception && importMode === "use_hours") &&
        !specialHours &&
        worked !== null &&
        (hasSplit || suppliedTotal !== null) &&
        worked !== total)
    )
      issues.push(
        "The working hours do not match the shift times and break, or the supplied totals disagree. Review the row.",
      );
    if (draft.remarks.length > 500) issues.push("Remarks must be 500 characters or fewer.");
    if (!punches && !hasSplit && suppliedTotal === null && !draft.status)
      issues.push("Enter shift times, hours or an attendance status.");
    if (
      !HISTORICAL_STATUSES.includes(status as HistoricalWorkbookRow["status"]) ||
      (!fixedPay && total > 0 !== (status === "present" || status === "half_day"))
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
      overnight: actual?.overnight ?? span?.overnight ?? false,
      ...(fixedPay
        ? { fixedPay: { actualMinutes: actual?.minutes ?? null, payableMinutes: expectedPayable } }
        : {}),
      shiftType,
      proposedNight,
      breakSuggestion: detected.issue ? null : breakSuggestion,
      issues,
      row:
        person && !issues.length
          ? {
              employeeId: person.id,
              ...(shiftType ? { shiftType } : {}),
              ...(draft.exception ? { exceptionReason: draft.exception } : {}),
              date,
              ...(importMode ? { importMode } : {}),
              regularMinutes: fixedPay
                ? expectedPayable
                : punches
                  ? regular
                  : (regular ?? (hasSplit ? 0 : total)),
              additionalMinutes: fixedPay ? 0 : punches ? additional : (additional ?? 0),
              overtimeMinutes: fixedPay ? (overtime ?? 0) : punches ? overtime : (overtime ?? 0),
              status: status as HistoricalWorkbookRow["status"],
              reference,
              ...(punches ? { punches } : {}),
              ...(suppliedBreak !== null ? { breakMinutes: suppliedBreak } : {}),
              ...(suppliedTotal !== null ? { totalMinutes: suppliedTotal } : {}),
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
          "Use the shift start date and choose Day Shift or Night Shift. Night Shift remarks propose a shift for review.",
        ],
        [
          "Use the effective shift policy for attendance-based employees. Fixed monthly salary uses 8 payable hours for Present and 4 for Half day, even when actual punches differ. For a paid Night Shift break, enter only the actual start and checkout. Break punches and duration can be left blank.",
        ],
        [
          "Supply actual start and end, reported hours, or both. Night Shift clocks after midnight belong to the next calendar day.",
        ],
        [
          "A policy exception requires an authorized reviewer and a reason. The import leaves overtime approval to payroll.",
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
