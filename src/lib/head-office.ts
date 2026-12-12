import { supabase } from "@/integrations/supabase/client";
import { withPayroll } from "@/integrations/supabase/payroll-database";
import type { OfficeWork } from "@/lib/payroll/historical-types";
import type { PolicyVersion } from "@/lib/site-office";
import { historyDate, workbookPunch } from "@/lib/payroll/historical-workbook";

export type OfficeStatus = "present" | "absent" | "half_day" | "leave";
export const OFFICE_STATUS: Record<OfficeStatus, string> = {
  present: "Present",
  absent: "Absent",
  half_day: "Half-day",
  leave: "On approved leave",
};
export type OfficeSchedule = {
  start: number;
  end: number;
  breakMinutes: number;
  graceMinutes: number;
  days: number[];
  overtimeBasis: "threshold" | "end";
  overtimeAfter: number | null;
};
export type OfficeAttendance = {
  status: OfficeStatus;
  source: "head_office" | "head_office_excel";
  remarks: string;
  office: OfficeWork;
  regular: number;
  additional: number;
  overtime: number;
};
export type OfficePerson = {
  id: string;
  name: string;
  code: string;
  teamId: string | null;
  attendance: (OfficeAttendance & { updatedAt: string }) | null;
};
export type OfficeReportRow = OfficeAttendance & {
  id: string;
  name: string;
  code: string;
  date: string;
};
export type OfficeEntry = {
  employeeId: string;
  expectedAt: string | null;
  status: OfficeStatus;
  checkIn: number | null;
  checkout: number | null;
  breakMinutes: number | null;
  remarks: string;
  source?: "excel";
};

export function officeSchedule(versions: readonly PolicyVersion[], date: string) {
  const effective = versions.find(
    ({ effective_from, policy }) =>
      effective_from <= date &&
      policy &&
      typeof policy === "object" &&
      !Array.isArray(policy) &&
      policy["office"],
  );
  return (effective?.policy as { office?: OfficeSchedule } | undefined)?.office ?? null;
}

export function officeStatus(attendance: Pick<OfficeAttendance, "status" | "office">) {
  if (attendance.status !== "present") return OFFICE_STATUS[attendance.status];
  if (attendance.office.lateMinutes)
    return attendance.office.checkout === null ? "Late · checked in" : "Late";
  return attendance.office.checkout === null ? "Checked in" : "Present";
}

export async function getOfficeRoster(site: string, date: string) {
  const { data, error } = await withPayroll(supabase).rpc("head_office_attendance", {
    p_site: site,
    p_day: date,
    p_action: "roster",
  });
  if (error) throw error;
  return data as OfficePerson[];
}

export async function writeOfficeAttendance(
  site: string,
  day: string,
  entries: OfficeEntry[],
  remove = false,
) {
  const { error } = await withPayroll(supabase).rpc("head_office_attendance", {
    p_site: site,
    p_day: day,
    p_action: remove ? "delete" : "save",
    p_rows: entries,
  });
  if (error) throw error;
}

export async function saveOfficeSchedule(site: string, date: string, schedule: OfficeSchedule) {
  const { error } = await withPayroll(supabase).rpc("save_head_office_schedule", {
    p_site: site,
    p_effective: date,
    p_schedule: schedule,
  });
  if (error) throw error;
}

export async function getOfficeReport(site: string, from: string, to: string) {
  const result: OfficeReportRow[] = [];
  for (;;) {
    const last = result.at(-1);
    const { data, error } = await withPayroll(supabase).rpc("head_office_report", {
      p_site: site,
      p_from: from,
      p_to: to,
      ...(last ? { p_after: last.date, p_worker: last.id } : {}),
    });
    if (error) throw error;
    const rows = data as OfficeReportRow[];
    result.push(...rows);
    if (rows.length < 1000) return result;
  }
}

export const officeWorkbookHeaders = [
  "Employee ID",
  "Date",
  "Status",
  "Check-in",
  "Checkout",
  "Break (minutes)",
  "Remarks",
];

export function reviewOfficeWorkbook(
  rows: readonly (readonly unknown[])[],
  date: string,
  roster: readonly OfficePerson[],
  today: { date: string; minutes: number },
  defaultBreak: number,
) {
  const [header, ...body] = rows;
  if (
    !header ||
    officeWorkbookHeaders.some((value, index) => String(header[index]).trim() !== value)
  )
    throw new Error("Use the Head Office Excel template and keep its column headings.");

  const employees = new Map(roster.map((person) => [person.code.trim().toLowerCase(), person]));
  const seen = new Set<string>();
  return body.flatMap((row, index) => {
    if (!row.some((value) => value != null && value !== "")) return [];
    const values = officeWorkbookHeaders.map((_, field) => String(row[field] ?? "").trim());
    const [code, rawDate, rawStatus, rawIn, rawOut, rawBreak, remarks] = values;
    const person = employees.get(code!.toLowerCase());
    const day = row[1] instanceof Date ? row[1].toISOString().slice(0, 10) : historyDate(rawDate!);
    const status = rawStatus!.toLowerCase().replace(/[ -]+/g, "_");
    const checkIn = workbookPunch(rawIn!);
    const checkout = workbookPunch(rawOut!);
    const breakMinutes = rawBreak === "" ? null : Number(rawBreak);
    const work = status === "present" || status === "half_day";
    const duplicate = !!person && (seen.has(person.id) || !!person.attendance);
    let issue = "";
    if (!person) issue = "Enter the ID of an employee assigned to Head Office on this date.";
    else if (duplicate) issue = "Attendance already exists for this employee and date.";
    else if (day !== date) issue = "Enter the selected attendance date.";
    else if (!Object.hasOwn(OFFICE_STATUS, status))
      issue = "Use present, absent, half-day or leave.";
    else if (remarks!.length > 500 || (date < today.date && remarks!.length < 5))
      issue = "For past entries, enter a reason of 5 to 500 characters.";
    else if (
      [checkIn, checkout].some(Number.isNaN) ||
      (breakMinutes !== null &&
        (!Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes >= 1440)) ||
      (work &&
        (checkIn === null ||
          checkIn >= 1440 ||
          (checkout === null && (date < today.date || status === "half_day")) ||
          (checkout !== null &&
            (checkout >= 1440 || checkout - checkIn <= (breakMinutes ?? defaultBreak))) ||
          (date === today.date && Math.max(checkIn, checkout ?? 0) > today.minutes)))
    )
      issue = "Check the completed AM/PM times and make sure the break is shorter than the shift.";
    const entry: OfficeEntry | null =
      person && !issue
        ? {
            employeeId: person.id,
            expectedAt: null,
            status: status as OfficeStatus,
            checkIn,
            checkout,
            breakMinutes,
            remarks: remarks!,
            source: "excel",
          }
        : null;
    if (entry) seen.add(entry.employeeId);
    return [{ line: index + 2, values, person, duplicate, issue, entry }];
  });
}
