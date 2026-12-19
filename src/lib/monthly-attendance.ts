import { getOfficeReport, officeStatus } from "./head-office";
import type { AttendanceDay, AttendanceWorker } from "./monthly-workbooks";
import {
  attendancePeople,
  fetchCalendar,
  fetchDays,
  fetchEmployees,
  indexDays,
  monthRange,
  summarize,
  type Site,
} from "./site-office";

type RegisterDay = AttendanceDay & {
  source?: string;
  remarks?: string;
  label?: string;
  punches?: Record<string, number | null>;
};
export type MonthlyAttendancePerson = Omit<AttendanceWorker, "days"> & {
  id: string;
  teamId: string | null;
  days: RegisterDay[];
};

export async function loadMonthlyAttendance(
  site: Site,
  month: string,
  now: NonNullable<Parameters<typeof summarize>[5]>,
) {
  const { from, to } = monthRange(month);
  const last = to > now.date ? now.date : to;
  if (from > last) return [];
  if (site.department === "head_office") {
    const [employees, rows] = await Promise.all([
      fetchEmployees(site.id),
      getOfficeReport(site.id, from, last),
    ]);
    const people = new Map<string, MonthlyAttendancePerson>(
      employees
        .filter((worker) => worker.status === "active")
        .map((worker) => [
          worker.id,
          {
            id: worker.id,
            code: worker.employee_code,
            name: worker.full_name,
            designation: worker.designation,
            staffType: worker.staff_type,
            teamId: worker.team_id,
            days: [],
          },
        ]),
    );
    for (const row of rows) {
      const person = people.get(row.id) ?? {
        id: row.id,
        code: row.code,
        name: row.name,
        ...(row.designation ? { designation: row.designation } : {}),
        staffType: row.staffType ?? null,
        teamId: null,
        days: [],
      };
      if (!person.staffType && row.staffType) person.staffType = row.staffType;
      person.days.push({
        date: row.date,
        status:
          row.status === "present" && row.office.checkout === null ? "in_progress" : row.status,
        label: officeStatus(row),
        regular: row.regular,
        additional: row.additional,
        overtime: row.overtime,
        source: row.source,
        remarks: row.remarks,
        punches: { "Check-in": row.office.checkIn, Checkout: row.office.checkout },
      });
      people.set(row.id, person);
    }
    return [...people.values()];
  }

  const [employees, rows, calendar] = await Promise.all([
    fetchEmployees(site.id),
    fetchDays(from, last, site.id),
    fetchCalendar(site.id, from, last),
  ]);
  const indexed = indexDays(rows);
  const byEmployee = new Map<string, RegisterDay[]>();
  for (const row of indexed.values()) {
    const summary = summarize(row.employeeId, site.id, row.date, indexed, calendar, now);
    const list = byEmployee.get(row.employeeId) ?? [];
    list.push({
      date: row.date,
      status: summary.status,
      shiftType: summary.shiftType ?? null,
      breakMinutes: summary.breakMinutes,
      regular: summary.regular,
      ...(summary.actualWorkMinutes !== undefined
        ? { actualWorkMinutes: summary.actualWorkMinutes }
        : {}),
      ...(summary.regularPayableMinutes !== undefined
        ? { regularPayableMinutes: summary.regularPayableMinutes }
        : {}),
      additional:
        summary.additional ?? Math.max(summary.worked - summary.overtime - summary.regular, 0),
      overtime: summary.overtime,
      ...(summary.source ? { source: summary.source } : {}),
      ...(summary.remarks ? { remarks: summary.remarks } : {}),
      punches: {
        "Morning in": summary.events.mi,
        "Morning out": summary.events.mo,
        "Afternoon in": summary.events.ai,
        "Final out": summary.events.fo,
        "Overtime start": summary.overtimeStart ?? null,
        "Overtime end": summary.overtimeEnd ?? null,
      },
    });
    byEmployee.set(row.employeeId, list);
  }
  return attendancePeople(employees, rows)
    .filter((worker) => worker.status === "active" || byEmployee.has(worker.id))
    .map((worker) => ({
      id: worker.id,
      code: worker.employee_code,
      name: worker.full_name,
      designation: worker.designation,
      staffType: worker.staff_type ?? null,
      teamId: worker.team_id,
      days: byEmployee.get(worker.id) ?? [],
    }));
}
