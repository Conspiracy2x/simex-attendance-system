import { datesBetween, SHIFT_LABELS, type ShiftType } from "./attendance-rules";
import { formatMoney } from "./payroll/money";
import { monthRange } from "./site-office";

type ExportSite = { name: string; department?: string };
type Value = string | number | null | { minutes: number; status: "half_day" };
export type AttendanceDay = {
  date: string;
  shiftType?: ShiftType | null;
  breakMinutes?: number | null;
  status: string;
  regular: number;
  regularPayableMinutes?: number;
  actualWorkMinutes?: number | null;
  additional: number;
  overtime: number;
};
export type AttendanceWorker = {
  code: string;
  name: string;
  designation?: string;
  staffType?: string | null;
  team?: string;
  days: AttendanceDay[];
};
export type SalaryRecord = {
  employee_id?: string;
  staff_type?: string | null;
  employee_code: string;
  full_name: string;
  designation: string;
  status: string;
  net: string;
  paid: string | null;
  calculation: {
    issues?: string[];
    basic?: string;
    category?: string | null;
    monthlyBasic?: string | null;
    dailyRate?: string | null;
    hourlyRate?: string | null;
    overtimeRate?: string | null;
    workingDays?: number | null;
    overtimeHours?: number | null;
    regular?: string;
    overtime?: string;
    allowances?: string;
    deductions?: string;
    food?: string;
    mobile?: string;
    other?: string;
    advance?: string;
    gross?: string;
    totalHours?: number | null;
    effectiveOvertimeRate?: string | null;
    dailyHours?: (number | null)[];
    dailyEarnings?: (string | null)[];
    days?: {
      date: string;
      shiftType?: ShiftType | null;
      actualMinutes?: number | null;
      siteId?: string | null;
      payableMinutes?: number | null;
      eligibleOvertimeMinutes?: number | null;
      regularMinutes?: number | null;
      regularPayableMinutes?: number | null;
      additionalMinutes?: number | null;
      approvedLeaveUnits?: number | null;
      holiday?: boolean | null;
      payableOvertimeMinutes?: number;
      allowances?: { id: string; amount: string }[];
      regularEarnings: string;
      overtimeEarnings: string;
      status: string;
      attendanceSource?: string;
    }[];
  };
};
const common = ["SL", "Employee ID", "Name", "Designation"];
const statuses: Record<string, string> = {
  absent: "A",
  leave: "L",
  holiday: "HD",
  rest_day: "R",
  incomplete: "Incomplete",
  in_progress: "Incomplete",
  pending: "Pending",
};
function daysOf(month: string) {
  const { from, to } = monthRange(month);
  return datesBetween(from, to);
}
function scope(site: ExportSite, month: string, generated: string, detail: string) {
  return `SIMEX Bangladesh · ${site.department === "head_office" ? "Head Office" : "Site Office"} · ${site.name} · ${month} · Generated ${generated} · ${detail}`;
}
function sum(values: (number | null)[]) {
  const known = values.filter((value): value is number => value !== null);
  return known.length ? known.reduce((total, value) => total + value, 0) : null;
}
export const poisha = (value?: string | null) =>
  typeof value === "string" && /^-?\d{1,18}$/.test(value) ? BigInt(value) : null;
const money = (value: bigint | null) => (value === null ? null : formatMoney(value));
const sumMoney = (values: (string | null)[]) => {
  const known = values.filter((value): value is string => value !== null);
  return known.length
    ? money(known.reduce((total, value) => total + BigInt(value.replace(".", "")), 0n))
    : null;
};

/** Daily register and Excel use the same saved evidence and missing-value rules. */
export function savedDayEarnings(
  status: string | null,
  calculation: SalaryRecord["calculation"] | null,
  day: NonNullable<SalaryRecord["calculation"]["days"]>[number] | undefined,
  dayIndex: number,
) {
  if (status === "historical") return poisha(calculation?.dailyEarnings?.[dayIndex]);
  if (!day) return null;
  const regular = poisha(day.regularEarnings);
  const overtime = poisha(day.overtimeEarnings);
  if (regular === null || overtime === null) return null;
  return regular + overtime === 0n &&
    !day.attendanceSource &&
    !day.actualMinutes &&
    !day.approvedLeaveUnits &&
    !day.holiday
    ? null
    : regular + overtime;
}

export function recordedWorkMinutes(day: AttendanceDay | undefined) {
  return !day || ["incomplete", "in_progress", "pending"].includes(day.status)
    ? null
    : day.actualWorkMinutes === undefined
      ? day.regular + day.additional + day.overtime
      : day.actualWorkMinutes;
}

export function combinedDayBasis(
  status: string | null,
  calculation: SalaryRecord["calculation"] | null,
  day: NonNullable<SalaryRecord["calculation"]["days"]>[number] | undefined,
  dayIndex: number,
) {
  const earnings = savedDayEarnings(status, calculation, day, dayIndex);
  const imported = calculation?.dailyHours?.[dayIndex];
  const importedMinutes =
    status === "historical" &&
    typeof imported === "number" &&
    Number.isFinite(imported) &&
    imported >= 0 &&
    imported <= 24
      ? Math.round(imported * 60)
      : null;
  const hasSnapshot =
    status === "historical"
      ? earnings !== null || importedMinutes !== null
      : !!day && (earnings !== null || day.actualMinutes != null || !!day.attendanceSource);
  const minutes =
    importedMinutes ??
    (day && (day.actualMinutes || day.attendanceSource || day.approvedLeaveUnits || day.holiday)
      ? (day.actualMinutes ?? null)
      : null);
  return { earnings, hasSnapshot, minutes };
}

function shiftDates(days: readonly { date: string; shiftType?: ShiftType | null }[]) {
  const entries = days.flatMap((day) =>
    day.shiftType ? [`${day.date.slice(-2)} ${SHIFT_LABELS[day.shiftType]}`] : [],
  );
  return entries.length ? entries.join(", ") : null;
}

export function attendanceWorkbook(
  site: ExportSite,
  month: string,
  generated: string,
  people: AttendanceWorker[],
) {
  const dates = daysOf(month);
  const includeShifts = people.some((worker) => worker.days.some((day) => day.shiftType));
  const includeFixedPay = people.some((person) =>
    person.days.some((day) => day.regularPayableMinutes !== undefined),
  );
  const matrix = people.map((person) => {
    const byDay = new Map(person.days.map((day) => [day.date, day]));
    const days = dates.flatMap((date) => (byDay.has(date) ? [byDay.get(date)!] : []));
    const usable = days.filter((day) => recordedWorkMinutes(day) !== null);
    return {
      person,
      minutes: dates.map((date) => recordedWorkMinutes(byDay.get(date))),
      cells: dates.map<Value>((date) => {
        const d = byDay.get(date);
        if (!d) return null;
        const total =
          d.actualWorkMinutes === undefined
            ? d.regular + d.additional + d.overtime
            : d.actualWorkMinutes;
        if (total === null) return statuses[d.status] ?? null;
        return d.status === "half_day"
          ? { minutes: total, status: "half_day" }
          : (statuses[d.status] ?? total);
      }),
      totals: [
        days.length,
        days.filter((day) => day.status === "present").length,
        days.filter((day) => day.status === "half_day").length,
        days.filter((day) => day.status === "absent").length,
        days.filter((day) => day.status === "leave").length,
        ...(["regular", "additional", "overtime"] as const).map((type) =>
          sum(usable.map((day) => day[type])),
        ),
        sum(usable.map(recordedWorkMinutes)),
        ...(includeFixedPay ? [sum(days.map((day) => day.regularPayableMinutes ?? null))] : []),
      ],
    };
  });
  const durations = [...dates.map(() => "duration" as const)];
  const summary = [
    "Recorded days",
    "Present",
    "Half days",
    "Absent",
    "Leave",
    "Regular (min)",
    "Additional (min)",
    "Overtime (min)",
    "Worked (min)",
    ...(includeFixedPay ? ["Fixed regular payable (min)"] : []),
  ];
  return {
    sheet: "Monthly Attendance",
    title: "Monthly Attendance",
    context: scope(
      site,
      month,
      generated,
      "Staff type and designation are current employee details. A = absent, L = leave, HD = holiday, R = rest day.",
    ),
    headers: [
      ...common,
      "Team",
      ...dates,
      ...summary,
      "Current Staff Type",
      ...(includeShifts ? ["Shift Type by work day"] : []),
    ],
    types: [undefined, "text" as const, undefined, undefined, undefined, ...durations],
    freezeColumns: 3,
    filter: true,
    rows: matrix.map(({ person, cells, totals }, i) => [
      i + 1,
      person.code,
      person.name,
      person.designation ?? null,
      person.team ?? null,
      ...cells,
      ...totals,
      person.staffType ?? null,
      ...(includeShifts ? [shiftDates(person.days)] : []),
    ]),
    totals: [
      "Known totals",
      null,
      null,
      null,
      null,
      ...dates.map((_, i) => sum(matrix.map(({ minutes }) => minutes[i] ?? null))),
      ...summary.map((_, i) => sum(matrix.map(({ totals }) => totals[i] ?? null))),
      null,
      ...(includeShifts ? [null] : []),
    ],
  };
}

export function savedAllowances(record: SalaryRecord) {
  const { calculation: c, status } = record;
  const total = poisha(c.allowances);
  if (total !== null || status !== "historical") return total;
  const entries = [c.food, c.mobile, c.other].map(poisha);
  return entries.some((value) => value !== null)
    ? entries.reduce<bigint>((total, value) => total + (value ?? 0n), 0n)
    : null;
}

export function salaryWorkbook(
  site: ExportSite,
  month: string,
  generated: string,
  records: SalaryRecord[],
) {
  const dates = daysOf(month);
  const includeShifts = records.some((record) =>
    record.calculation.days?.some((day) => day.shiftType),
  );
  const includeFixedPay = records.some(({ calculation }) =>
    calculation.days?.some((day) => day.regularPayableMinutes != null),
  );
  const headers = [
    ...common,
    "Category",
    "Monthly basic (BDT)",
    "Daily rate (BDT)",
    "Hourly rate (BDT)",
    "Overtime rate (BDT)",
    "Payroll status",
    ...dates,
    "Working days",
    "Payable overtime (min)",
    "Worked (min)",
    ...(includeFixedPay ? ["Fixed regular payable (min)"] : []),
    "Basic earnings (BDT)",
    "Overtime earnings (BDT)",
    "Food allowance (BDT)",
    "Mobile allowance (BDT)",
    "Other allowances (BDT)",
    "Allowances (BDT)",
    "Gross (BDT)",
    "Advance deductions (BDT)",
    "Deductions (BDT)",
    "Net payable (BDT)",
    "Paid (BDT)",
    "Outstanding (BDT)",
    "Daily reconciliation",
    "Current Staff Type",
    ...(includeShifts ? ["Shift Type by work day"] : []),
  ];
  const rows = records.map((r, index) => {
    const c = r.calculation;
    const historical = r.status === "historical";
    const days = new Map((c.days ?? []).map((d) => [d.date, d]));
    const amounts = dates.map((date, i) => money(savedDayEarnings(r.status, c, days.get(date), i)));
    const daily = sumMoney(amounts);
    const basic = poisha(c.regular ?? c.basic);
    const overtime = poisha(c.overtime);
    const target = basic !== null && overtime !== null ? basic + overtime : null;
    const gross = poisha(c.gross),
      net = poisha(r.net);
    const paid = historical || r.status === "draft" ? null : poisha(r.paid);
    const allowances = savedAllowances(r);
    const minutes = historical
      ? c.totalHours != null
        ? Math.round(c.totalHours * 60)
        : null
      : sum([...days.values()].map((d) => d.actualMinutes ?? null));
    const allowance = (kind: "food" | "mobile" | "other") => {
      if (historical) return money(poisha(c[kind]));
      const entries = [...days.values()].flatMap((day) => day.allowances ?? []);
      const matching = entries.filter(({ id }) =>
        kind === "other"
          ? !["food", "mobile"].includes(id.toLowerCase())
          : id.toLowerCase() === kind,
      );
      const values = matching
        .map(({ amount }) => poisha(amount))
        .filter((value): value is bigint => value !== null);
      return values.length ? money(values.reduce((a, b) => a + b, 0n)) : null;
    };
    const workingDays = historical
      ? (c.workingDays ?? null)
      : days.size
        ? [...days.values()].filter(
            ({ status, actualMinutes }) =>
              (actualMinutes ?? 0) > 0 || ["present", "half_day"].includes(status),
          ).length
        : null;
    const overtimeMinutes = historical
      ? c.overtimeHours == null
        ? null
        : Math.round(c.overtimeHours * 60)
      : sum([...days.values()].map((day) => day.payableOvertimeMinutes ?? null));
    const state =
      r.status === "draft"
        ? c.issues?.length
          ? "Incomplete draft"
          : "Draft estimate"
        : r.status === "historical"
          ? "Historical import"
          : r.status === "approved"
            ? "Finalized · unpaid"
            : r.status;
    return [
      index + 1,
      r.employee_code,
      r.full_name,
      r.designation,
      c.category ?? null,
      money(poisha(c.monthlyBasic)),
      money(poisha(c.dailyRate)),
      money(poisha(c.hourlyRate)),
      money(poisha(c.overtimeRate)),
      state,
      ...amounts,
      workingDays,
      overtimeMinutes,
      minutes,
      ...(includeFixedPay
        ? [sum([...days.values()].map((day) => day.regularPayableMinutes ?? null))]
        : []),
      money(basic),
      money(overtime),
      allowance("food"),
      allowance("mobile"),
      allowance("other"),
      money(allowances),
      money(gross),
      money(poisha(c.advance)),
      money(poisha(c.deductions)),
      money(net),
      money(paid),
      money(net === null || paid === null ? null : net - paid),
      historical
        ? daily === null
          ? "Daily earnings unavailable"
          : "Source daily earnings"
        : c.issues?.length ||
            daily === null ||
            target === null ||
            BigInt(daily.replace(".", "")) !== target
          ? "Review daily earnings"
          : "Matches basic and overtime",
      r.staff_type ?? null,
      ...(includeShifts ? [shiftDates(c.days ?? [])] : []),
    ];
  });
  const firstDate = headers.indexOf(dates[0]!);
  const firstSummary = firstDate + dates.length;
  const firstAmount = firstSummary + (includeFixedPay ? 4 : 3);
  const groups = new Map<string, typeof rows>();
  records.forEach(({ status }, index) => {
    const group =
      status === "historical"
        ? "Historical totals"
        : status === "draft"
          ? "Draft totals"
          : "Finalized totals";
    const current = groups.get(group) ?? [];
    current.push(rows[index]!);
    groups.set(group, current);
  });
  return {
    sheet: "Monthly Salary",
    title: "Monthly Salary",
    context: scope(
      site,
      month,
      generated,
      "Daily BDT: basic and overtime. Historical rows show source earnings. Employee details are current.",
    ),
    headers,
    rows,
    freezeColumns: 3,
    filter: true,
    types: headers.map((_, i) =>
      i === 1
        ? ("text" as const)
        : i >= firstDate && i < firstDate + dates.length
          ? ("money" as const)
          : undefined,
    ),
    subtotalRows: [...groups].map(([label, group]) =>
      headers.map((_, i) =>
        i === 0
          ? label
          : (i >= firstDate && i < firstDate + dates.length) ||
              (i >= firstAmount && i < headers.length - (includeShifts ? 3 : 2))
            ? sumMoney(group.map((row) => (typeof row[i] === "string" ? (row[i] as string) : null)))
            : i >= firstSummary && i < firstAmount
              ? sum(group.map((row) => (typeof row[i] === "number" ? (row[i] as number) : null)))
              : null,
      ),
    ),
  };
}
