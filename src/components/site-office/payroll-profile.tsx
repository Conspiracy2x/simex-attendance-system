import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { Button } from "@/components/ui/button";
import {
  requestPayroll,
  useEligibilityHistory,
  usePayrollAccess,
  usePayrollScope,
} from "@/lib/payroll/api";
import { roundRatio } from "@/lib/payroll/money";
import { runPayroll } from "@/lib/payroll/payroll.functions";
import { useSiteOffice } from "./context";
import {
  hoursAndMinutes,
  payrollMoney,
  salaryMethodName,
  salaryRates,
  type SalaryRevision,
} from "@/lib/payroll/presentation";
import { DailyPayroll, PayrollFigures, PayrollStatus } from "./payroll-presentation";

import { EligibilityEditor, EligibilityHistory } from "./salary-eligibility";

type PeriodSalary = {
  id: string;
  month: string;
  status: string;
  net: string;
  paid: string;
  calculation?: {
    regular?: string;
    overtime?: string;
    allowances?: string;
    deductions?: string;
    days?: Record<string, string | number>[];
  };
};

type SalaryProfileData = {
  structures: SalaryRevision[];
  liabilities: PeriodSalary[];
  advances: { id: string; amount: string; balance: string; issued_on: string }[];
  payments: {
    id: string;
    amount: string;
    paid_on: string;
    reference: string;
    reverses: string | null;
  }[];
};

export function PayrollProfile({ employee, site }: { employee: string; site: string }) {
  const scope = usePayrollScope();
  const access = usePayrollAccess();
  const { now, department } = useSiteOffice();
  const month = `${now.date.slice(0, 7)}-01`;
  const canView = !access.isError && access.data?.capabilities.includes("view") === true;
  const eligibility = useEligibilityHistory(site, employee, canView);
  const result = useQuery({
    queryKey: [...scope, site, "profile", employee, month],
    queryFn: () =>
      requestPayroll<SalaryProfileData>(site, "employee", { employeeId: employee, month }),
    enabled: canView,
    gcTime: 0,
  });
  const history = useQuery({
    queryKey: [...scope, site, "profileHistory", employee],
    queryFn: () => requestPayroll<SalaryProfileData>(site, "employee", { employeeId: employee }),
    enabled: canView,
    gcTime: 0,
  });
  const currentMonth = result.data?.liabilities[0];
  const approved =
    currentMonth && ["approved", "partially_paid", "paid"].includes(currentMonth.status);
  const estimate = useQuery({
    queryKey: [...scope, site, "profileEstimate", employee, month],
    queryFn: async () => {
      const response = await runPayroll({
        data: { site, employeeId: employee, month, preview: true },
      });
      if (!response.ok) throw new Error(response.message);
      return response.estimate;
    },
    enabled:
      canView &&
      result.isSuccess &&
      (!currentMonth || currentMonth.status === "draft") &&
      access.data?.capabilities.includes("generate") === true,
    retry: false,
    gcTime: 0,
  });

  if (access.isPending) return <p role="status">Checking salary access…</p>;
  if (!canView)
    return (
      <p className="text-sm text-muted-foreground">
        Your account cannot view salary information for this site.
      </p>
    );
  if (result.isPending) return <p role="status">Loading salary…</p>;
  if (result.isError)
    return (
      <p role="alert" className="text-sm text-destructive">
        {result.error.message} Try reopening the Salary tab.
      </p>
    );

  const current = result.data.structures.find((revision) => revision.effective_from <= now.date);
  const rates = current ? salaryRates(current) : null;
  const eligible = eligibility.data?.find((version) => version.effectiveFrom <= now.date)?.eligible;
  const hourly =
    eligible && current?.monthly_minutes
      ? roundRatio(BigInt(current.monthly_basic) * 60n, BigInt(current.monthly_minutes))
      : null;
  const calculation = currentMonth?.calculation;
  const savedDays = calculation?.days ?? [];
  const durations = (key: string) =>
    savedDays.length ? savedDays.reduce((total, day) => total + Number(day[key] ?? 0), 0) : null;
  const savedAdvanceBalance = result.data.advances.reduce(
    (total, advance) => total + BigInt(advance.balance),
    0n,
  );
  const earned = (regular?: string, overtime?: string) =>
    regular == null ? null : BigInt(regular) + BigInt(overtime ?? 0);

  return (
    <div className="grid gap-4 text-sm">
      <section className="grid gap-3 rounded-lg border p-3">
        <h3 className="font-semibold">Current salary structure</h3>
        {eligibility.data && <EligibilityHistory versions={eligibility.data} today={now.date} />}
        {access.data?.capabilities.includes("structures") && (
          <div>
            <EligibilityEditor
              key={employee}
              site={site}
              today={now.date}
              employees={[{ id: employee, full_name: "", employee_code: "" }]}
            />
          </div>
        )}

        {eligibility.error && (
          <p className="text-destructive" role="alert">
            {eligibility.error.message}
          </p>
        )}
        {current && rates ? (
          <>
            <p className="text-muted-foreground">
              {eligible === undefined
                ? salaryMethodName(current.method)
                : eligible
                  ? "Hourly salary"
                  : "Fixed monthly salary"}{" "}
              · Salary structure effective {current.effective_from}
            </p>
            <PayrollFigures
              items={[
                ["Monthly basic salary", payrollMoney(current.monthly_basic)],
                ...(eligible === true
                  ? ([
                      ["Standard monthly hours", hoursAndMinutes(current.monthly_minutes)],
                      ["Hourly rate", payrollMoney(hourly)],
                      ["Overtime hourly rate (1×)", payrollMoney(hourly)],
                    ] as [string, string][])
                  : eligible === false
                    ? []
                    : ([
                        ["Hourly rate", payrollMoney(rates.hourly)],
                        ["Daily rate", payrollMoney(rates.daily)],
                        ["Standard hours per day", hoursAndMinutes(current.standard_daily_minutes)],
                        [
                          "Salary days",
                          current.salary_days == null ? "—" : String(current.salary_days),
                        ],
                      ] as [string, string][])),
              ]}
            />
            {eligible === false && (
              <p className="text-muted-foreground">
                Extra working hours are recorded for attendance and do not increase fixed salary.
              </p>
            )}
          </>
        ) : (
          <p className="text-muted-foreground">
            No current salary structure. Ask a payroll administrator to add the agreed rates and
            working hours.
          </p>
        )}
      </section>
      <section className="grid gap-3 rounded-lg border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">This month’s earnings</h3>
          <PayrollStatus status={currentMonth?.status ?? null} configured={!!current} />
        </div>
        <PayrollFigures
          items={[
            [
              "Regular hours",
              hoursAndMinutes(estimate.data?.regularMinutes ?? durations("regularMinutes")),
            ],
            [
              "Payable overtime",
              hoursAndMinutes(
                estimate.data?.overtimeMinutes ?? durations("payableOvertimeMinutes"),
              ),
            ],
            [
              "Earned before extras or deductions",
              payrollMoney(
                earned(
                  estimate.data?.regular ?? calculation?.regular,
                  estimate.data?.overtime ?? calculation?.overtime,
                ),
              ),
            ],
            [
              "Regular and additional earnings",
              payrollMoney(estimate.data?.regular ?? calculation?.regular),
            ],
            ["Overtime earnings", payrollMoney(estimate.data?.overtime ?? calculation?.overtime)],
            ["Allowances", payrollMoney(estimate.data?.allowances ?? calculation?.allowances)],
            ["Deductions", payrollMoney(estimate.data?.deductions ?? calculation?.deductions)],
            ["Advance balance", payrollMoney(savedAdvanceBalance)],
            [
              "Estimated amount payable",
              payrollMoney(
                estimate.data?.net ?? (currentMonth?.status === "draft" ? currentMonth.net : null),
              ),
            ],
            ["Approved salary", payrollMoney(approved ? currentMonth.net : null)],
            ...(currentMonth?.status === "historical"
              ? [["Imported historical salary", payrollMoney(currentMonth.net)] as [string, string]]
              : []),
            ["Paid", payrollMoney(approved ? currentMonth.paid : null)],
            [
              "Still to pay",
              payrollMoney(approved ? BigInt(currentMonth.net) - BigInt(currentMonth.paid) : null),
            ],
          ]}
        />
        {estimate.data?.issueCount ? (
          <p className="text-muted-foreground">
            The estimate includes {estimate.data.issueCount} flagged items. Open payroll to review
            them before approval.
          </p>
        ) : null}
        {estimate.isFetching && (
          <p role="status" className="text-muted-foreground">
            Updating the attendance estimate…
          </p>
        )}
        {!currentMonth && !estimate.data && !estimate.isFetching && (
          <p className="text-muted-foreground">
            No salary calculation has been saved for this month.
          </p>
        )}
        {savedDays.length > 0 && <DailyPayroll days={savedDays} />}
      </section>
      <details className="rounded-lg border p-3">
        <summary className="cursor-pointer py-1 font-medium">
          Payment history for this month
        </summary>
        {result.data.payments.length ? (
          <ul className="mt-2 divide-y">
            {result.data.payments.map((row) => (
              <li className="break-words py-2" key={row.id}>
                {row.paid_on} · {payrollMoney(row.amount)} · {row.reference}
                {row.reverses ? " · Reversal" : ""}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-muted-foreground">
            No payments have been recorded for this month.
          </p>
        )}
      </details>
      <details className="rounded-lg border p-3">
        <summary className="cursor-pointer py-1 font-medium">Salary changes</summary>
        <ul className="mt-2 divide-y">
          {result.data.structures.map((row) => (
            <li className="py-2" key={row.id}>
              {row.effective_from} · {salaryMethodName(row.method)} ·{" "}
              {payrollMoney(row.monthly_basic)}
            </li>
          ))}
        </ul>
        {!result.data.structures.length && (
          <p className="mt-2 text-muted-foreground">No salary settings have been saved.</p>
        )}
      </details>
      <details className="rounded-lg border p-3">
        <summary className="cursor-pointer py-1 font-medium">Monthly payroll history</summary>
        {history.isPending && <p role="status">Loading payroll history…</p>}
        {history.isError && (
          <p role="alert" className="text-destructive">
            {history.error.message}
          </p>
        )}
        <ul className="mt-2 divide-y">
          {history.data?.liabilities.map((row) => (
            <li className="flex flex-wrap items-center justify-between gap-2 py-2" key={row.id}>
              <span>
                {row.month.slice(0, 7)} · {payrollMoney(row.net)}
                {row.status === "historical" &&
                  BigInt(row.paid) === 0n &&
                  " · Payment not recorded"}
              </span>
              <PayrollStatus status={row.status} configured={!!current} />
              {department === "head_office" ? (
                <Link
                  className="font-medium text-primary underline"
                  to="/head-office"
                  search={{ view: "payroll", employee, month: row.month }}
                >
                  Open month
                </Link>
              ) : (
                <Link
                  className="font-medium text-primary underline"
                  to="/site-office/salary"
                  search={{ employee, month: row.month }}
                >
                  Open month
                </Link>
              )}
            </li>
          ))}
        </ul>
        {history.data?.liabilities.length === 0 && (
          <p className="mt-2 text-muted-foreground">No payroll history yet.</p>
        )}
      </details>
      <Button asChild className="justify-self-start">
        {department === "head_office" ? (
          <Link to="/head-office" search={{ view: "payroll", employee, month }}>
            Open payroll and salary slip
          </Link>
        ) : (
          <Link to="/site-office/salary" search={{ employee, month }}>
            Open payroll and salary slip
          </Link>
        )}
      </Button>
    </div>
  );
}
