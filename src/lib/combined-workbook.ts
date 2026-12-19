import { datesBetween } from "./attendance-rules";
import { formatMoney } from "./payroll/money";
import {
  combinedDayBasis,
  poisha,
  recordedWorkMinutes,
  savedAllowances,
  type SalaryRecord,
} from "./monthly-workbooks";
import type { MonthlyAttendancePerson } from "./monthly-attendance";
import { reportTotals } from "./report-workbook";
import { monthRange } from "./site-office";

type EmployeeIdentity = {
  id: string;
  employee_code: string;
  full_name: string;
  staff_type?: string | null;
  designation: string;
};
type Value = number | string | null;

const employeesHeading = ["SL", "Employee ID", "Employee Name", "Staff Type", "Designation"];
const ratesHeading = ["Monthly Basic Salary (BDT)", "Hourly Rate (BDT)", "Overtime Rate (BDT)"];
const totalsHeading = [
  "Total Actual Hours (min)",
  "Total Regular Hours (min)",
  "Total Additional Hours (min)",
  "Total Overtime Hours (min)",
  "Payable Overtime Hours (min)",
  "Total Payable Hours (min)",
  "Basic Earnings (BDT)",
  "Overtime Earnings (BDT)",
  "Allowances (BDT)",
  "Gross Salary (BDT)",
  "Advance Deductions (BDT)",
  "Other Deductions (BDT)",
  "Net Payable (BDT)",
  "Payroll Status",
  "Payment Status",
];

const money = (value: bigint | null) => (value === null ? null : formatMoney(value));
function sum(values: (number | null | undefined)[]) {
  return values.reduce<number | null>(
    (total, value) => (value == null ? total : (total ?? 0) + value),
    null,
  );
}

function payrollStatus(salary: SalaryRecord | undefined) {
  switch (salary?.status) {
    case "draft":
      return salary.calculation.issues?.length ? "Draft · needs review" : "Draft estimate";
    case "historical":
      return "Historical import";
    case "approved":
    case "partially_paid":
    case "paid":
      return "Finalized";
    default:
      return null;
  }
}

const paymentStatus: Record<string, string> = {
  approved: "Unpaid",
  partially_paid: "Partly paid",
  paid: "Paid",
};

/** Workers are the full filtered roster. Payroll data comes exclusively from the export RPC. */
export function combinedWorkbook(
  site: { name: string; department?: string },
  month: string,
  generated: string,
  employees: readonly EmployeeIdentity[],
  attendance: readonly MonthlyAttendancePerson[],
  salaries: readonly SalaryRecord[],
) {
  const { from, to } = monthRange(month);
  const dates = datesBetween(from, to);
  const attendanceById = new Map(attendance.map((person) => [person.id, person]));
  const salaryById = new Map(salaries.map((salary) => [salary.employee_id, salary]));
  const prefix = [...employeesHeading, ...ratesHeading];
  const headers = [
    ...prefix,
    ...dates.flatMap(() => ["Actual Hours (min)", "Daily Earnings (BDT)"]),
    ...totalsHeading,
  ];
  const rows = employees.map((employee, index): Value[] => {
    const attendancePerson = attendanceById.get(employee.id);
    const salary = salaryById.get(employee.id);
    const c = salary?.calculation;
    const current = new Map(attendancePerson?.days.map((day) => [day.date, day]));
    const saved = new Map(c?.days?.map((day) => [day.date, day]));
    const daily = dates.map((date, index) => {
      const entry = current.get(date);
      const day = saved.get(date);
      const basis = combinedDayBasis(salary?.status ?? null, c ?? null, day, index);
      const currentMinutes = recordedWorkMinutes(entry);
      const recorded = currentMinutes === null ? undefined : entry;
      return {
        minutes: basis.hasSnapshot ? basis.minutes : currentMinutes,
        earnings: basis.earnings,
        regular: basis.hasSnapshot ? day?.regularMinutes : recorded?.regular,
        additional: basis.hasSnapshot ? day?.additionalMinutes : recorded?.additional,
        overtime: basis.hasSnapshot ? day?.eligibleOvertimeMinutes : recorded?.overtime,
        payableOvertime: day?.payableOvertimeMinutes,
        payable: day?.payableMinutes,
      };
    });
    const deductions = poisha(c?.deductions);
    const advance = poisha(c?.advance);
    // Historical files store the two deductions separately. Calculated snapshots store a total.
    const other =
      salary?.status === "historical"
        ? deductions
        : deductions !== null && advance !== null
          ? deductions - advance
          : null;
    return [
      index + 1,
      employee.employee_code,
      employee.full_name,
      employee.staff_type ?? attendancePerson?.staffType ?? salary?.staff_type ?? null,
      employee.designation,
      money(poisha(c?.monthlyBasic)),
      money(poisha(c?.hourlyRate)),
      money(
        poisha(
          c?.effectiveOvertimeRate ?? (salary?.status === "historical" ? c?.overtimeRate : null),
        ),
      ),
      ...daily.flatMap(({ minutes, earnings }) => [minutes, money(earnings)]),
      sum(daily.map((day) => day.minutes)),
      sum(daily.map((day) => day.regular)),
      sum(daily.map((day) => day.additional)),
      sum(daily.map((day) => day.overtime)),
      sum(daily.map((day) => day.payableOvertime)),
      sum(daily.map((day) => day.payable)),
      money(poisha(c?.regular ?? c?.basic)),
      money(poisha(c?.overtime)),
      money(salary ? savedAllowances(salary) : null),
      money(poisha(c?.gross)),
      money(advance),
      money(other),
      money(poisha(salary?.net)),
      payrollStatus(salary),
      paymentStatus[salary?.status ?? ""] ?? null,
    ];
  });
  const totals = (label: string, lines: Value[][]) =>
    reportTotals(headers, lines).map((value, i) =>
      i === 0 ? label : i < prefix.length ? null : value,
    );
  const drafts = rows.filter(
    (_, index) => salaryById.get(employees[index]!.id)?.status === "draft",
  );
  const department = site.department === "head_office" ? "Head Office" : "Site Office";
  return {
    sheet: "Combined Attendance & Salary",
    title: drafts.length
      ? "Combined Attendance & Salary · Includes Drafts"
      : "Combined Attendance & Salary",
    context: `SIMEX Bangladesh · ${department} · ${site.name} · ${month} · Generated ${generated} · Daily earnings exclude monthly adjustments. Saved payroll hours take precedence where available. Regular hours follow the saved pay arrangement, and actual hours are shown separately. Totals sum known values.`,
    headers,
    headerGroups: [
      { title: "Employee", columns: employeesHeading.length },
      { title: "Salary Terms", columns: ratesHeading.length },
      ...dates.map((date) => ({ title: date, columns: 2 })),
      { title: "Monthly Summary", columns: totalsHeading.length },
    ],
    widths: [
      24,
      16,
      undefined,
      undefined,
      undefined,
      ...ratesHeading.map(() => 19),
      ...dates.flatMap(() => [21, 17]),
    ],
    types: [undefined, "text" as const],
    moneyFormat: '"BDT "#,##0.00',
    rows,
    subtotalRows: drafts.length ? [totals("Draft subtotal", drafts)] : [],
    totals: totals("Monthly grand total", rows),
    freezeColumns: 3,
    filter: true,
  };
}
