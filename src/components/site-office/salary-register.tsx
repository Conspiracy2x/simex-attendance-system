import { useState, type ReactNode } from "react";
import { Settings2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { formatDuration } from "@/lib/attendance-rules";
import {
  payrollMoney,
  salaryMethodName,
  salaryRates,
  type SalaryRevision,
} from "@/lib/payroll/presentation";
import type { SalaryEligibility } from "@/lib/payroll/api";
import type { Site } from "@/lib/site-office";
import { MonthlyRegister } from "./monthly-register";
import { PayrollStatus } from "./payroll-presentation";

type AttendanceFigure =
  | "recorded"
  | "present"
  | "absent"
  | "leave"
  | "regularMinutes"
  | "additionalMinutes"
  | "overtimeMinutes"
  | "payableOvertimeMinutes";
type MoneyFigure =
  | "monthlyBasic"
  | "basic"
  | "regular"
  | "overtime"
  | "food"
  | "mobile"
  | "other"
  | "allowances"
  | "advance"
  | "deductions"
  | "gross";
export type SalaryRegisterWorker = {
  id: string;
  full_name: string;
  employee_code: string;
  designation: string;
  staff_type?: string | null;
  team_id: string | null;
  status: string | null;
  category: string | null;
  net: string | null;
  paid: string | null;
  structure?: SalaryRevision | null;
  figures?: Partial<
    Record<MoneyFigure, string> & Record<AttendanceFigure, number> & { issues: number }
  > | null;
};

type Column = {
  key: string;
  title: string;
  number?: boolean;
  cell: (worker: SalaryRegisterWorker) => ReactNode;
};
type Group = { id: string; title: string; columns: Column[] };
const empty = "—";
const duration = (minutes?: number) => (minutes == null ? empty : formatDuration(minutes));
const moneyColumn = (key: MoneyFigure, title: string): Column => ({
  key,
  title,
  number: true,
  cell: (worker) => payrollMoney(worker.figures?.[key]),
});
const attendanceColumn = (key: AttendanceFigure, title: string): Column => ({
  key,
  title,
  number: true,
  cell: (worker) =>
    key.endsWith("Minutes") ? duration(worker.figures?.[key]) : (worker.figures?.[key] ?? empty),
});
const method: Column = {
  key: "method",
  title: "Pay method",
  cell: ({ structure }) => (structure ? salaryMethodName(structure.method) : empty),
};
const basic: Column = {
  key: "monthlyBasic",
  title: "Monthly basic",
  number: true,
  cell: ({ structure, figures }) => payrollMoney(figures?.monthlyBasic ?? structure?.monthly_basic),
};
const effectiveDate: Column = {
  key: "effective",
  title: "Effective from",
  cell: ({ structure }) => structure?.effective_from ?? empty,
};
const rateColumns: Column[] = [
  {
    key: "hourly",
    title: "Hourly rate",
    number: true,
    cell: ({ structure }) => payrollMoney(structure ? salaryRates(structure).hourly : null),
  },
  {
    key: "daily",
    title: "Daily rate",
    number: true,
    cell: ({ structure }) => payrollMoney(structure ? salaryRates(structure).daily : null),
  },
  {
    key: "otRate",
    title: "Overtime rate",
    number: true,
    cell: ({ structure }) =>
      structure
        ? structure.overtime_rate == null
          ? "Policy rate"
          : payrollMoney(structure.overtime_rate)
        : empty,
  },
];
const standardColumns: Column[] = [
  {
    key: "salaryDays",
    title: "Standard days",
    number: true,
    cell: ({ structure }) => structure?.salary_days ?? empty,
  },
  {
    key: "monthlyHours",
    title: "Standard monthly hours",
    number: true,
    cell: ({ structure }) => duration(structure?.monthly_minutes),
  },
  {
    key: "dailyHours",
    title: "Standard daily hours",
    number: true,
    cell: ({ structure }) => duration(structure?.standard_daily_minutes),
  },
];
const liveLiability = ({ status }: SalaryRegisterWorker) =>
  status !== null && ["approved", "paid", "partially_paid"].includes(status);
const monthlyDefaults: Column[] = [
  {
    key: "status",
    title: "Payroll status",
    cell: ({ status, category, figures }) =>
      status === "draft" && figures?.issues ? (
        <span className="text-destructive">Incomplete draft</span>
      ) : (
        <PayrollStatus status={status} configured={!!category} />
      ),
  },
  { key: "net", title: "Net payable", number: true, cell: ({ net }) => payrollMoney(net) },
  {
    key: "outstanding",
    title: "Outstanding",
    number: true,
    cell: (worker) =>
      liveLiability(worker) && worker.net != null && worker.paid != null
        ? payrollMoney(BigInt(worker.net) - BigInt(worker.paid))
        : empty,
  },
];
const employeeDefaults: Column[] = [
  {
    key: "configured",
    title: "Configuration",
    cell: ({ category }) =>
      category ? (
        <span>Configured · {category}</span>
      ) : (
        <span className="text-destructive">Needs salary setup</span>
      ),
  },
  method,
  basic,
  effectiveDate,
];
const monthlyGroups: Group[] = [
  { id: "rates", title: "Salary rates", columns: [method, basic, ...rateColumns] },
  {
    id: "days",
    title: "Attendance days",
    columns: [
      attendanceColumn("recorded", "Recorded days"),
      attendanceColumn("present", "Present"),
      attendanceColumn("absent", "Absent"),
      attendanceColumn("leave", "Leave"),
    ],
  },
  {
    id: "hours",
    title: "Working hours",
    columns: [
      attendanceColumn("regularMinutes", "Regular hours"),
      attendanceColumn("additionalMinutes", "Additional hours"),
      attendanceColumn("overtimeMinutes", "Eligible overtime"),
      attendanceColumn("payableOvertimeMinutes", "Payable overtime"),
    ],
  },
  {
    id: "earnings",
    title: "Earnings and allowances",
    columns: [
      moneyColumn("regular", "Regular and additional earnings"),
      moneyColumn("overtime", "Overtime earnings"),
      moneyColumn("food", "Food allowance"),
      moneyColumn("mobile", "Mobile allowance"),
      moneyColumn("other", "Other allowances"),
      moneyColumn("allowances", "All allowances"),
      moneyColumn("gross", "Gross earnings"),
    ],
  },
  {
    id: "payments",
    title: "Deductions and payments",
    columns: [
      moneyColumn("advance", "Advance deductions"),
      moneyColumn("deductions", "All deductions"),
      {
        key: "otherDeductions",
        title: "Other deductions",
        number: true,
        cell: ({ figures }) =>
          figures?.deductions != null && figures.advance != null
            ? payrollMoney(BigInt(figures.deductions) - BigInt(figures.advance))
            : empty,
      },
      {
        key: "paid",
        title: "Paid",
        number: true,
        cell: (worker) => (liveLiability(worker) ? payrollMoney(worker.paid) : empty),
      },
    ],
  },
];

export function SalaryRegister({
  workers,
  teamNames,
  location,
  structures,
  eligibility,
  monthly,
  onEmployee,
}: {
  workers: SalaryRegisterWorker[];
  teamNames: ReadonlyMap<string, string>;
  location: string;
  structures: boolean;
  eligibility?: Record<string, SalaryEligibility | null>;
  monthly?: { site: Site; month: string; allWorkers: SalaryRegisterWorker[] };
  onEmployee: (id: string) => void;
}) {
  const [visible, setVisible] = useState<string[]>([]);
  const locationGroup = {
    id: "location",
    title: "Team and location",
    columns: [
      {
        key: "location",
        title: "Team / location",
        cell: (worker: SalaryRegisterWorker) =>
          (worker.team_id && teamNames.get(worker.team_id)) || location,
      },
    ],
  };
  const employeeGroup: Group = {
    id: "identity",
    title: "Employee details",
    columns: [
      { key: "category", title: "Category", cell: ({ category }) => category ?? empty },
      ...locationGroup.columns,
    ],
  };
  const groups: Group[] = structures
    ? [
        { id: "terms", title: "Days and working hours", columns: standardColumns },
        { id: "rates", title: "Salary rates", columns: rateColumns },
        locationGroup,
      ]
    : [...monthlyGroups, employeeGroup];
  const defaults =
    structures && eligibility
      ? [
          ...employeeDefaults.map((column) =>
            column.key !== "method"
              ? column
              : {
                  ...column,
                  cell: (worker: SalaryRegisterWorker) => {
                    const decision = eligibility[worker.id];
                    return decision
                      ? decision.eligible
                        ? "Hourly salary"
                        : "Fixed monthly salary"
                      : column.cell(worker);
                  },
                },
          ),
          {
            key: "eligibility",
            title: "Overtime eligible",
            cell: ({ id }: SalaryRegisterWorker) =>
              eligibility[id] ? (eligibility[id]?.eligible ? "Yes" : "No") : "Needs configuration",
          },
        ]
      : structures
        ? employeeDefaults
        : monthlyDefaults;
  const optional = groups.flatMap((group) =>
    group.columns.filter(({ key }) => visible.includes(key)),
  );
  const columns = [...defaults, ...optional];
  const monthlyColumns = [
    ...new Map(
      [
        ...columns,
        moneyColumn("allowances", "Allowances"),
        moneyColumn("deductions", "All deductions"),
      ].map((col) => [col.key, col]),
    ).values(),
  ];

  return (
    <div className="grid min-w-0 gap-2">
      <details className="rounded-lg border bg-card p-3">
        <summary className="cursor-pointer text-sm font-medium">
          <Settings2 className="mr-1 inline size-4 align-text-bottom" aria-hidden />
          Show columns {optional.length > 0 && `(${optional.length} extra)`}
        </summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {groups.map(({ id, title, columns: options }) => (
            <fieldset key={id} className="rounded border px-2 pb-1">
              <legend className="px-1 text-xs font-semibold">{title}</legend>
              {options.map(({ key, title }) => (
                <label key={key} className="flex min-h-10 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={visible.includes(key)}
                    onChange={(event) =>
                      setVisible((items) =>
                        event.target.checked
                          ? [...items, key]
                          : items.filter((item) => item !== key),
                      )
                    }
                  />
                  {title}
                </label>
              ))}
            </fieldset>
          ))}
          {!!optional.length && (
            <Button className="w-fit" size="sm" variant="ghost" onClick={() => setVisible([])}>
              Reset columns
            </Button>
          )}
        </div>
      </details>
      {monthly ? (
        <MonthlyRegister
          key={monthly.month}
          site={monthly.site}
          month={monthly.month}
          workers={workers}
          allWorkers={monthly.allWorkers}
          columns={monthlyColumns}
          onEmployee={onEmployee}
        />
      ) : (
        <>
          <div
            tabIndex={0}
            role="region"
            aria-label={structures ? "Salary structure table" : "Monthly salary table"}
            className="hidden max-h-[65vh] min-w-0 overflow-auto rounded-lg border bg-card md:block"
          >
            <table className="w-full border-separate border-spacing-0 text-sm">
              <thead className="sticky top-0 z-20 bg-muted">
                <tr>
                  <th
                    scope="col"
                    className="sticky left-0 z-10 min-w-44 border-b border-r bg-muted p-2 text-left"
                  >
                    Employee
                  </th>
                  {columns.map(({ key, title, number }) => (
                    <th
                      scope="col"
                      key={key}
                      className={`min-w-28 border-b p-2 ${number ? "text-right" : "text-left"}`}
                    >
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {workers.map((worker) => (
                  <tr key={worker.id} className="group hover:bg-muted/50">
                    <th
                      scope="row"
                      className="sticky left-0 z-10 border-b border-r bg-card p-2 text-left group-hover:bg-muted"
                    >
                      <Button
                        variant="link"
                        className="h-auto min-h-9 justify-start whitespace-normal p-0 text-left"
                        onClick={() => onEmployee(worker.id)}
                      >
                        {worker.full_name}
                      </Button>
                      <span className="block text-xs font-normal text-muted-foreground">
                        {worker.employee_code}
                        {worker.staff_type && ` · ${worker.staff_type}`}
                        {worker.designation && ` · ${worker.designation}`}
                      </span>
                    </th>
                    {columns.map(({ key, number, cell }) => (
                      <td
                        key={key}
                        className={`border-b p-2 ${number ? "text-right tabular-nums whitespace-nowrap" : ""}`}
                      >
                        {cell(worker)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="divide-y rounded-lg border bg-card md:hidden">
            {workers.map((worker) => (
              <li key={worker.id} className="grid min-w-0 gap-2 p-3">
                <div>
                  <Button
                    variant="link"
                    className="h-auto min-h-10 justify-start whitespace-normal p-0 text-left"
                    onClick={() => onEmployee(worker.id)}
                  >
                    {worker.full_name}
                  </Button>
                  <p className="break-words text-xs text-muted-foreground">
                    {[worker.employee_code, worker.staff_type, worker.designation]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <dl className="grid grid-cols-2 gap-2 text-sm">
                  {defaults.map(({ key, title, cell }) => (
                    <div key={key}>
                      <dt className="text-xs text-muted-foreground">{title}</dt>
                      <dd className="tabular-nums">{cell(worker)}</dd>
                    </div>
                  ))}
                </dl>
                {!!optional.length && (
                  <details className="border-t pt-1">
                    <summary className="cursor-pointer py-2 text-sm">More details</summary>
                    <dl className="grid grid-cols-2 gap-2 text-sm">
                      {optional.map(({ key, title, cell }) => (
                        <div key={key}>
                          <dt className="text-xs text-muted-foreground">{title}</dt>
                          <dd className="tabular-nums">{cell(worker)}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
