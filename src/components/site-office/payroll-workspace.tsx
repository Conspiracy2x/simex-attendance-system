import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import type { Json } from "@/integrations/supabase/types";
import { requestPayroll, usePayrollAccess, usePayrollScope } from "@/lib/payroll/api";
import { PAYROLL_CATEGORIES } from "@/lib/payroll/calculation";
import { field, rupees } from "@/lib/payroll/form-values";
import { formatMoney } from "@/lib/payroll/money";
import { runPayroll, runPayrollBatch } from "@/lib/payroll/payroll.functions";
import { downloadBlob, fetchEmployees, fetchStaff, fetchTeams } from "@/lib/site-office";
import { useSiteOffice } from "./context";
import { Control, GrantForm, PayrollForm, PolicyForm, StructureForm } from "./payroll-forms";
import { PayrollImport } from "./payroll-import";
import { Empty, PageTitle, inputClass } from "./ui";

type Liability = {
  id: string;
  site_id?: string;
  scope_sites?: string[];
  month: string;
  status: string;
  revision: number;
  net: string;
  paid: string;
  calculation: {
    allocationBasis?: string;
    issues?: string[];
    regular?: string;
    overtime?: string;
    allowances?: string;
    deductions?: string;
    gross?: string;
    days?: Record<string, string | number>[];
    allocations?: { projectId: string; amount: string }[];
  };
};
type Employee = {
  id: string;
  full_name: string;
  employee_code: string;
  designation: string;
  team_id: string | null;
  status: string | null;
  category: string | null;
  net: string | null;
  paid: string | null;
};
type Detail = {
  liabilities: Liability[];
  structures: {
    id: string;
    effective_from: string;
    category: string;
    method: string;
    monthly_basic: string;
  }[];
  adjustments: { id: string; kind: string; amount: string; reason: string }[];
  advances: {
    id: string;
    amount: string;
    balance: string;
    issued_on: string;
    repayments: { id: string; month: string; amount: string; posted_at: string | null }[];
  }[];
  payments: {
    id: string;
    paid_on: string;
    amount: string;
    reference: string;
    reverses: string | null;
  }[];
};
type SummaryReport = Liability & { full_name: string; employee_code: string; designation: string };
type Register = {
  full_name: string;
  employee_code: string;
  event_date: string;
  detail: string;
  amount: string | null;
  units: string | null;
  note: string | null;
  reference: string;
};
type Report = SummaryReport | Register;
const REPORT_NAMES = {
  summary: "Combined salary summary",
  hours: "Daily working-hour register",
  overtime: "Overtime earnings",
  advances: "Advances and repayments",
  allowances: "Allowances",
  deductions: "Deductions",
  payments: "Payment history",
  projects: "Project allocation",
  history: "12-month salary history",
} as const;
type ReportKind = keyof typeof REPORT_NAMES;

const money = (value?: string | null) =>
  value == null ? "—" : `BDT ${formatMoney(BigInt(value))}`;
const breakdownNames = ["regular", "overtime", "allowances", "deductions", "gross"] as const;
const label = (value: string) =>
  value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());

function reportTable(kind: ReportKind, records: Report[]) {
  if (kind === "summary") {
    return {
      columns: [
        "Employee",
        "Code",
        "Designation",
        "Status",
        "Gross (BDT)",
        "Net (BDT)",
        "Paid (BDT)",
        "Outstanding (BDT)",
      ],
      rows: records.flatMap((row) =>
        "calculation" in row
          ? [
              [
                row.full_name,
                row.employee_code,
                row.designation,
                label(row.status),
                row.calculation.gross == null ? "" : formatMoney(BigInt(row.calculation.gross)),
                formatMoney(BigInt(row.net)),
                row.status === "historical" ? "" : formatMoney(BigInt(row.paid)),
                row.status === "historical" ? "" : formatMoney(BigInt(row.net) - BigInt(row.paid)),
              ],
            ]
          : [],
      ),
    };
  }
  const minutes = kind === "hours" || kind === "overtime";
  return {
    columns: [
      "Employee",
      "Code",
      "Date",
      "Detail",
      ...(kind === "hours"
        ? ["Worked minutes", "Payable minutes"]
        : kind === "overtime"
          ? ["Amount (BDT)", "Payable minutes", "Eligible minutes"]
          : ["Amount (BDT)", "Notes"]),
      ...(kind === "payments" ? ["Reference"] : []),
    ],
    rows: records.flatMap((row) =>
      "event_date" in row
        ? [
            [
              row.full_name,
              row.employee_code,
              row.event_date,
              label(row.detail),
              ...(kind === "hours"
                ? []
                : [row.amount == null ? "" : formatMoney(BigInt(row.amount))]),
              ...(minutes ? [row.units ?? ""] : []),
              row.note ?? "",
              ...(kind === "payments" ? [row.reference] : []),
            ],
          ]
        : [],
    ),
  };
}

function Alert({ error }: { error: unknown }) {
  return error ? (
    <p className="text-sm text-destructive" role="alert">
      {error instanceof Error ? error.message : String(error)}
    </p>
  ) : null;
}

export function PayrollWorkspace({ initialEmployee }: { initialEmployee?: string }) {
  const { site, sites, now } = useSiteOffice();
  const access = usePayrollAccess();
  const scope = usePayrollScope();
  const cache = useQueryClient();
  const [month, setMonth] = useState(now.date.slice(0, 7));
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [team, setTeam] = useState("");
  const [category, setCategory] = useState("");
  const [tab, setTab] = useState<"payroll" | "settings" | "import" | "reports">("payroll");
  const [employee, setEmployee] = useState<string | null>(initialEmployee ?? null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [reportOffset, setReportOffset] = useState(0);
  const [reportKind, setReportKind] = useState<ReportKind>("summary");
  const [reportCategory, setReportCategory] = useState("");
  const [reportPayment, setReportPayment] = useState("");
  const reportFilters =
    reportKind === "summary"
      ? { category: reportCategory, ...(reportPayment ? { paymentStatus: reportPayment } : {}) }
      : {};
  const [confirming, setConfirming] = useState(false);
  const permissions = access.isError ? [] : (access.data?.capabilities ?? []);
  const canView = permissions.includes("view") && !!site;
  const id = site?.id ?? "";
  const period = `${month}-01`;
  const workers = useQuery({
    queryKey: [...scope, "list", period, page, search, team, category],
    queryFn: () =>
      requestPayroll<{ workers: Employee[] }>(id, "list", {
        month: period,
        offset: page * 100,
        search,
        team,
        category,
      }),
    enabled: canView && tab === "payroll",
    gcTime: 0,
  });
  const teams = useQuery({
    queryKey: [...scope, "teamOptions"],
    queryFn: () => fetchTeams(id),
    enabled: canView && tab === "payroll",
    gcTime: 0,
  });
  const overview = useQuery({
    queryKey: [...scope, "overview", period],
    queryFn: () =>
      requestPayroll<{
        workers: number;
        drafts: number;
        estimated: string;
        payable: string;
        paid: string;
        outstanding: string;
        projectExpense: string | null;
      }>(id, "overview", { month: period }),
    enabled: canView && tab === "payroll",
    gcTime: 0,
  });
  const detail = useQuery({
    queryKey: [...scope, "employee", employee, period],
    queryFn: () => requestPayroll<Detail>(id, "employee", { employeeId: employee, month: period }),
    enabled: canView && !!employee && tab === "payroll",
    gcTime: 0,
  });
  const policies = useQuery({
    queryKey: [...scope, "policies"],
    queryFn: () =>
      requestPayroll<{ id: string; effective_from: string; confirmed_at: string | null }[]>(
        id,
        "policy_list",
      ),
    enabled: canView && tab === "settings",
    gcTime: 0,
  });
  const staff = useQuery({
    queryKey: [...scope, "staff"],
    queryFn: fetchStaff,
    enabled: canView && tab === "settings" && access.data?.developer === true,
    gcTime: 0,
  });
  const importEmployees = useQuery({
    queryKey: [...scope, "importRoster"],
    queryFn: () => fetchEmployees(id),
    enabled: canView && permissions.includes("import") && tab === "import",
    gcTime: 0,
  });
  const reports = useQuery({
    queryKey: [...scope, "reports", period, reportOffset, reportKind, reportFilters],
    queryFn: () =>
      requestPayroll<Report[]>(id, "report", {
        month: period,
        offset: reportOffset,
        kind: reportKind,
        ...reportFilters,
      }),
    enabled: canView && permissions.includes("reports") && tab === "reports",
    gcTime: 0,
  });
  const current = detail.data?.liabilities[0];
  const liveEstimate = useQuery({
    queryKey: [...scope, "estimate", employee, period],
    queryFn: async () => {
      const response = await runPayroll({
        data: { site: id, employeeId: employee!, month: period, preview: true },
      });
      if (!response.ok) throw new Error(response.message);
      return response.estimate ?? null;
    },
    enabled:
      canView &&
      permissions.includes("generate") &&
      !!employee &&
      tab === "payroll" &&
      detail.isSuccess &&
      (!current || current.status === "draft"),
    refetchInterval: 60_000,
    retry: false,
    gcTime: 0,
  });
  const draft = current?.status === "draft";
  const payable = current && ["approved", "partially_paid", "paid"].includes(current.status);
  const worker = workers.data?.workers.find((item) => item.id === employee);
  const unpaid = current ? (BigInt(current.net) - BigInt(current.paid)).toString() : null;
  const activity = detail.data;
  const siteNames = new Map(sites.map((project) => [project.id, project.name]));

  const submit = async (operation: string, payload: Record<string, Json>) => {
    await requestPayroll(id, operation, payload);
    await cache.invalidateQueries({ queryKey: scope });
  };

  const perform = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      await action();
      setMessage("Payroll updated.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to update payroll.");
    } finally {
      setBusy(false);
    }
  };

  const calculate = (approve = false) =>
    perform(async () => {
      if (!employee) return;
      const response = await runPayroll({
        data: {
          site: id,
          employeeId: employee,
          month: period,
          ...(approve && current ? { approvalRevision: current.revision } : {}),
        },
      });
      if (!response.ok) throw new Error(response.message);
      setConfirming(false);
      await cache.invalidateQueries({ queryKey: scope });
    });

  const generateFiltered = async () => {
    if (busy) return;
    setBusy(true);
    setMessage("Finding eligible employees across all pages…");
    let succeeded = 0;
    let failed = 0;
    let after: string | null = null;
    const examples: string[] = [];
    try {
      for (;;) {
        const batch: { id: string; employee_code: string }[] = await requestPayroll(
          id,
          "bulk_roster",
          {
            month: period,
            team,
            category,
            search,
            after,
          },
        );
        if (!batch.length) break;
        for (let start = 0; start < batch.length; start += 20) {
          const chunk = batch.slice(start, start + 20);
          const codes = new Map(chunk.map((person) => [person.id, person.employee_code]));
          const result = await runPayrollBatch({
            data: {
              site: id,
              month: period,
              employeeIds: chunk.map((person) => person.id),
            },
          });
          for (const item of result) {
            if (item.error) {
              failed++;
              if (examples.length < 3)
                examples.push(`${codes.get(item.employeeId)}: ${item.error}`);
            } else succeeded++;
          }
        }
        after = batch[batch.length - 1]!.id;
        setMessage(`${succeeded} drafts calculated · ${failed} failed so far.`);
        if (batch.length < 100) break;
      }
      setMessage(
        succeeded || failed
          ? `${succeeded} drafts calculated. ${failed} failed. ${examples.join(" ")}`
          : "No eligible payroll drafts match these filters.",
      );
    } catch (error) {
      setMessage(
        `Bulk generation stopped after saving ${succeeded} drafts. ${error instanceof Error ? error.message : "Please retry."}`,
      );
    } finally {
      setBusy(false);
      await cache.invalidateQueries({ queryKey: scope });
    }
  };

  async function exportReport(asPrint: boolean, employeeId?: string) {
    setBusy(true);
    setMessage("");
    try {
      const all: Report[] = [];
      const kind = employeeId ? "summary" : reportKind;
      for (let offset = 0; ; offset += 100) {
        const batch = await requestPayroll<Report[]>(id, "export", {
          month: period,
          offset,
          kind,
          ...(employeeId ? { employeeId } : reportFilters),
        });
        all.push(...batch);
        if (batch.length < 100) break;
      }
      const table = reportTable(kind, all);
      const rows = [table.columns, ...table.rows];
      if (asPrint) {
        const report = document.createElement("section");
        report.className = "hidden print:block";
        const heading = document.createElement("h1");
        heading.textContent = `SIMEX Bangladesh · ${site?.name ?? ""} ${employeeId ? "salary slip" : REPORT_NAMES[kind]} · ${month}`;
        report.append(heading);
        const table = document.createElement("table");
        for (const row of rows) {
          const line = table.insertRow();
          for (const fieldValue of row) line.insertCell().textContent = fieldValue;
        }
        report.append(table);
        const rules = document.createElement("style");
        report.className = "hidden print:block";
        report.id = "simex-payroll-print";
        rules.textContent =
          "@media print {body > :not(#simex-payroll-print) {display:none!important} #simex-payroll-print td {padding:5px;border:1px solid #999} #simex-payroll-print h1 {margin-bottom:12px;font-size:16px}}";
        report.prepend(rules);
        document.body.append(report);
        try {
          window.print();
        } finally {
          report.remove();
        }
      } else {
        const { default: writeExcel } = await import("write-excel-file/browser");
        downloadBlob(await writeExcel(rows).toBlob(), `simex-payroll-${kind}-${month}.xlsx`);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to export payroll.");
    } finally {
      setBusy(false);
    }
  }

  if (access.isPending && site) return <p role="status">Checking payroll access…</p>;
  if (!canView)
    return (
      <Empty title="Salary & Payroll unavailable">
        Payroll access is required for the selected site. Ask a Developer to check your access and
        the payroll setup.
      </Empty>
    );

  const visibleTabs = [
    { value: "payroll", text: "Monthly payroll", show: true },
    { value: "settings", text: "Settings", show: true },
    { value: "import", text: "Excel import", show: permissions.includes("import") },
    { value: "reports", text: "Reports", show: permissions.includes("reports") },
  ] as const;

  return (
    <section className="space-y-4">
      <PageTitle
        title="Salary & Payroll"
        description="Review attendance-based earnings, approvals and payments."
      />
      <div className="flex flex-wrap gap-2" role="group" aria-label="Payroll sections">
        {visibleTabs
          .filter((item) => item.show)
          .map((item) => (
            <Button
              key={item.value}
              type="button"
              variant={tab === item.value ? "default" : "outline"}
              onClick={() => {
                setTab(item.value);
                setMessage("");
              }}
            >
              {item.text}
            </Button>
          ))}
      </div>
      {message && (
        <p role="status" className="rounded-md border p-2 text-sm">
          {message}
        </p>
      )}
      {(tab === "payroll" || tab === "reports") && (
        <label className="grid max-w-xs gap-1 text-sm">
          Payroll month
          <input
            className={inputClass}
            type="month"
            value={month}
            onChange={(event) => {
              if (event.target.value) setMonth(event.target.value);
              setPage(0);
              setReportOffset(0);
              setConfirming(false);
            }}
          />
        </label>
      )}
      {tab === "payroll" && (
        <>
          <Alert error={overview.error} />
          {overview.data && (
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {[
                ["Pending drafts", overview.data.drafts],
                ["Draft estimate", money(overview.data.estimated)],
                ["Approved payable", money(overview.data.payable)],
                ["Recorded payments", money(overview.data.paid)],
                ["Outstanding", money(overview.data.outstanding)],
                ...(overview.data.projectExpense === null
                  ? []
                  : [["Approved project expense", money(overview.data.projectExpense)]]),
              ].map(([title, value]) => (
                <div key={title} className="rounded-md border bg-card p-2">
                  <dt className="text-xs text-muted-foreground">{title}</dt>
                  <dd className="text-sm font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          <label className="grid max-w-md gap-1 text-sm">
            Find employee
            <input
              className={inputClass}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(0);
              }}
            />
          </label>
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1 text-sm">
              Team
              <select
                className={inputClass}
                value={team}
                onChange={(event) => {
                  setTeam(event.target.value);
                  setPage(0);
                }}
              >
                <option value="">All teams</option>
                {teams.data?.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              Salary category
              <select
                className={inputClass}
                value={category}
                onChange={(event) => {
                  setCategory(event.target.value);
                  setPage(0);
                }}
              >
                <option value="">All categories</option>
                {PAYROLL_CATEGORIES.map((item) => (
                  <option key={item} value={item}>
                    {label(item)}
                  </option>
                ))}
              </select>
            </label>
            {permissions.includes("generate") && (
              <Button variant="outline" disabled={busy} onClick={() => void generateFiltered()}>
                Generate all matching drafts
              </Button>
            )}
          </div>
          <Alert error={workers.error} />
          {workers.isPending && <p role="status">Loading payroll…</p>}
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {workers.data?.workers.map((person) => (
              <li key={person.id}>
                <button
                  type="button"
                  onClick={() => {
                    setEmployee(person.id);
                    setConfirming(false);
                  }}
                  aria-pressed={person.id === employee}
                  className="w-full rounded-md border bg-card p-3 text-left aria-pressed:border-primary"
                >
                  <span className="block font-medium">{person.full_name}</span>
                  <span className="block text-sm text-muted-foreground">
                    {person.employee_code} ·{" "}
                    {person.status ? label(person.status) : "No payroll yet"}
                  </span>
                  {person.net && <span className="block text-sm">{money(person.net)}</span>}
                </button>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={(workers.data?.workers.length ?? 0) < 100}
              onClick={() => setPage(page + 1)}
            >
              Next
            </Button>
          </div>
          {employee && (
            <section
              aria-label="Employee payroll"
              className="space-y-3 rounded-lg border bg-card p-3"
            >
              <h2 className="text-lg font-semibold">{worker?.full_name ?? "Employee payroll"}</h2>
              <Alert error={detail.error} />
              {detail.isPending && <p role="status">Loading employee salary information…</p>}
              {liveEstimate.data && (
                <p className="rounded-md border p-2 text-sm">
                  Current attendance estimate · {money(liveEstimate.data.net)}
                  {liveEstimate.data.issueCount
                    ? ` · ${liveEstimate.data.issueCount} items to review`
                    : ""}
                </p>
              )}
              {activity && (
                <>
                  {current ? (
                    <>
                      <div className="grid gap-3 sm:grid-cols-3">
                        <div>
                          <p className="text-sm text-muted-foreground">
                            {label(current.status)} payable
                          </p>
                          <p className="font-semibold">{money(current.net)}</p>
                        </div>
                        <div>
                          <p className="text-sm text-muted-foreground">Recorded payments</p>
                          <p>
                            {current.status === "historical" ? "Not recorded" : money(current.paid)}
                          </p>
                        </div>
                        <div>
                          <p className="text-sm text-muted-foreground">Outstanding</p>
                          <p>{payable ? money(unpaid) : "—"}</p>
                        </div>
                      </div>
                      <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
                        {breakdownNames.map((name) => (
                          <div key={name}>
                            <dt className="text-muted-foreground">{label(name)}</dt>
                            <dd>{money(current.calculation[name])}</dd>
                          </div>
                        ))}
                      </dl>
                      {current.calculation.issues?.length ? (
                        <ul className="list-inside list-disc text-sm text-destructive">
                          {current.calculation.issues.map((issue) => (
                            <li key={issue}>{issue}</li>
                          ))}
                        </ul>
                      ) : null}
                      {current.calculation.days?.length ? (
                        <details className="rounded border p-2">
                          <summary className="cursor-pointer">Daily earnings</summary>
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-sm">
                              <thead>
                                <tr>
                                  {[
                                    "Date",
                                    "Worked minutes",
                                    "Payable minutes",
                                    "Overtime minutes",
                                    "Net",
                                  ].map((head) => (
                                    <th className="p-2" key={head}>
                                      {head}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {current.calculation.days.map((day) => (
                                  <tr key={day["date"]}>
                                    {[
                                      typeof day["date"] === "string" && worker ? (
                                        <Link
                                          className="text-primary underline"
                                          to="/site-office/day"
                                          search={{ date: day["date"], q: worker.employee_code }}
                                        >
                                          {day["date"]}
                                        </Link>
                                      ) : (
                                        day["date"]
                                      ),
                                      day["actualMinutes"],
                                      day["payableMinutes"],
                                      day["payableOvertimeMinutes"],
                                      money(String(day["net"])),
                                    ].map((value, i) => (
                                      <td className="p-2" key={i}>
                                        {value}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </details>
                      ) : null}
                      {current.calculation.allocations?.length ? (
                        <ul className="text-sm">
                          {current.calculation.allocations.map((entry) => (
                            <li key={entry.projectId}>
                              {siteNames.get(entry.projectId) ?? "Project expense"} ·{" "}
                              {money(entry.amount)}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      No payroll has been generated for this month.
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {current &&
                      !draft &&
                      permissions.includes("reports") &&
                      permissions.includes("export") && (
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => void exportReport(true, employee)}
                        >
                          Print salary slip
                        </Button>
                      )}
                    {permissions.includes("generate") && (!current || draft) && (
                      <Button disabled={busy} onClick={() => void calculate()}>
                        {current ? "Recalculate draft" : "Generate draft"}
                      </Button>
                    )}
                    {permissions.includes("approve") &&
                      draft &&
                      !current.calculation.issues?.length &&
                      (confirming ? (
                        <Button disabled={busy} onClick={() => void calculate(true)}>
                          Confirm approval and lock
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => setConfirming(true)}
                        >
                          Approve payroll
                        </Button>
                      ))}
                  </div>
                  {permissions.includes("structures") && (
                    <StructureForm employeeId={employee} submit={submit} />
                  )}
                  <details className="rounded border p-2">
                    <summary className="cursor-pointer">Salary revision history</summary>
                    <ul className="space-y-1 text-sm">
                      {activity.structures.map((revision) => (
                        <li key={revision.id}>
                          {revision.effective_from} · {label(revision.category)} ·{" "}
                          {label(revision.method)} · {money(revision.monthly_basic)}
                        </li>
                      ))}
                    </ul>
                  </details>
                  {permissions.includes("adjustments") && (!current || draft) && (
                    <PayrollForm
                      title="Record allowance or deduction"
                      submit={(data) =>
                        submit("adjustment", {
                          employeeId: employee,
                          month: period,
                          id: crypto.randomUUID(),
                          kind: field(data, "kind"),
                          amount: rupees(field(data, "amount")),
                          reason: field(data, "reason"),
                        })
                      }
                    >
                      <Control label="Type" name="kind" options={["allowance", "deduction"]} />
                      <Control label="Amount (BDT)" name="amount" />
                      <Control label="Reason" name="reason" />
                    </PayrollForm>
                  )}
                  {payable &&
                    permissions.includes("adjustments") &&
                    permissions.includes("approve") && (
                      <PayrollForm
                        title="Amend approved payroll"
                        button="Approve amendment"
                        submit={(data) =>
                          submit("amend", {
                            liabilityId: current.id,
                            revision: current.revision,
                            id: crypto.randomUUID(),
                            kind: field(data, "kind"),
                            amount: rupees(field(data, "amount")),
                            reason: field(data, "reason"),
                            projectId: field(data, "project") || null,
                          })
                        }
                      >
                        {current.calculation.allocationBasis !== "percentage" &&
                          current.calculation.allocationBasis !== "hours" && (
                            <Control
                              label="Project for added expense"
                              name="project"
                              required={false}
                              options={[
                                ...new Set([
                                  ...(current.scope_sites ?? []),
                                  current.site_id,
                                  ...(current.calculation.allocations ?? []).map(
                                    (row) => row.projectId,
                                  ),
                                ]),
                              ]
                                .filter(
                                  (project): project is string =>
                                    !!project && siteNames.has(project),
                                )
                                .map((value) => ({ value, label: siteNames.get(value)! }))}
                            />
                          )}
                        <Control
                          label="Amendment type"
                          name="kind"
                          options={["allowance", "deduction"]}
                        />
                        <Control label="Amount (BDT)" name="amount" />
                        <Control label="Reason" name="reason" />
                      </PayrollForm>
                    )}
                  {activity.adjustments.length > 0 && (
                    <ul className="text-sm">
                      {activity.adjustments.map((item) => (
                        <li key={item.id}>
                          {label(item.kind)} · {money(item.amount)} · {item.reason}
                        </li>
                      ))}
                    </ul>
                  )}
                  {permissions.includes("advances") && (
                    <>
                      <PayrollForm
                        title="Record salary advance"
                        submit={(data) =>
                          submit("advance", {
                            employeeId: employee,
                            id: crypto.randomUUID(),
                            issuedOn: field(data, "date"),
                            amount: rupees(field(data, "amount")),
                            reason: field(data, "reason"),
                          })
                        }
                      >
                        <Control label="Issued on" name="date" type="date" />
                        <Control label="Advance (BDT)" name="amount" />
                        <Control label="Reason" name="reason" />
                      </PayrollForm>
                      {activity.advances.length > 0 && (!current || draft) && (
                        <PayrollForm
                          title="Schedule an advance repayment"
                          submit={(data) =>
                            submit("repayment", {
                              employeeId: employee,
                              id: crypto.randomUUID(),
                              month: period,
                              advanceId: field(data, "advance"),
                              amount: rupees(field(data, "amount")),
                            })
                          }
                        >
                          <Control
                            label="Advance"
                            name="advance"
                            options={activity.advances.map((item) => ({
                              value: item.id,
                              label: `${item.issued_on} · ${money(item.balance)} outstanding`,
                            }))}
                          />
                          <Control label="Repayment (BDT)" name="amount" />
                        </PayrollForm>
                      )}
                    </>
                  )}
                  {activity.advances.length > 0 && (
                    <details className="rounded border p-2">
                      <summary className="cursor-pointer">Advances and repayments</summary>
                      <ul className="text-sm">
                        {activity.advances.map((item) => (
                          <li key={item.id}>
                            {item.issued_on} · {money(item.amount)} issued · {money(item.balance)}{" "}
                            outstanding
                            <ul className="ml-4 list-disc">
                              {item.repayments.map((repayment) => (
                                <li key={repayment.id}>
                                  {repayment.month} · {money(repayment.amount)} ·{" "}
                                  {repayment.posted_at ? "Posted" : "Scheduled"}
                                </li>
                              ))}
                            </ul>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {permissions.includes("adjustments") && draft && (
                    <AllocationForm
                      employee={employee}
                      period={period}
                      sites={sites}
                      submit={submit}
                    />
                  )}
                  {permissions.includes("payments") && payable && unpaid !== "0" && (
                    <PayrollForm
                      title="Record a salary payment"
                      submit={(data) =>
                        submit("payment", {
                          liabilityId: current.id,
                          id: crypto.randomUUID(),
                          amount: rupees(field(data, "amount")),
                          paidOn: field(data, "date"),
                          method: field(data, "method"),
                          reference: field(data, "ref"),
                          notes: field(data, "notes"),
                        })
                      }
                    >
                      <Control label="Amount (BDT)" name="amount" />
                      <Control label="Payment date" name="date" type="date" />
                      <Control
                        label="Payment method"
                        name="method"
                        options={["cash", "bank", "mobile", "other"]}
                      />
                      <Control label="Payment reference" name="ref" />
                      <Control label="Notes" name="notes" required={false} />
                    </PayrollForm>
                  )}
                  {activity.payments.length > 0 && (
                    <details className="rounded border p-2">
                      <summary className="cursor-pointer">Payment history</summary>
                      <ul className="text-sm">
                        {activity.payments.map((payment) => (
                          <li key={payment.id}>
                            {payment.paid_on} · {money(payment.amount)} · {payment.reference}
                            {payment.reverses ? " · Reversal" : ""}
                          </li>
                        ))}
                      </ul>
                      {current &&
                        permissions.includes("approve") &&
                        permissions.includes("payments") && (
                          <PayrollForm
                            title="Reverse a payment"
                            submit={(data) =>
                              submit("reverse_payment", {
                                liabilityId: current.id,
                                id: crypto.randomUUID(),
                                paymentId: field(data, "payment"),
                                notes: field(data, "notes"),
                              })
                            }
                          >
                            <Control
                              label="Payment reference"
                              name="payment"
                              options={activity.payments
                                .filter(
                                  (payment) =>
                                    !payment.reverses &&
                                    !activity.payments.some(
                                      (entry) => entry.reverses === payment.id,
                                    ),
                                )
                                .map((payment) => ({
                                  value: payment.id,
                                  label: payment.reference,
                                }))}
                            />
                            <Control label="Reversal reason" name="notes" />
                          </PayrollForm>
                        )}
                    </details>
                  )}
                </>
              )}
            </section>
          )}
        </>
      )}
      {tab === "settings" && (
        <>
          <Alert error={policies.error ?? staff.error} />
          <h2 className="font-semibold">Effective payroll policies</h2>
          <ul className="space-y-2 text-sm">
            {policies.data?.map((policy) => (
              <li key={policy.id} className="flex flex-wrap items-center gap-2">
                <span>
                  {policy.effective_from} · {policy.confirmed_at ? "Confirmed" : "Draft"}
                </span>
                {!policy.confirmed_at &&
                  permissions.includes("policies") &&
                  permissions.includes("approve") && (
                    <PayrollForm
                      title="Confirm this policy"
                      button="Confirm policy"
                      submit={() => submit("policy", { id: policy.id })}
                    >
                      <label className="text-sm">
                        <input type="checkbox" required /> Management has approved this payroll and
                        overtime policy.
                      </label>
                    </PayrollForm>
                  )}
              </li>
            ))}
          </ul>
          {permissions.includes("policies") && <PolicyForm submit={submit} />}
          {access.data?.developer && staff.data && <GrantForm staff={staff.data} submit={submit} />}
        </>
      )}
      {tab === "import" && permissions.includes("import") && (
        <>
          <Alert error={importEmployees.error} />
          {importEmployees.isPending && <p role="status">Loading the employee roster…</p>}
          {importEmployees.data && (
            <PayrollImport
              employees={importEmployees.data.map((item) => ({
                id: item.id,
                name: item.full_name,
                code: item.employee_code,
              }))}
              submit={submit}
            />
          )}
        </>
      )}
      {tab === "reports" && permissions.includes("reports") && (
        <>
          <div className="flex flex-wrap gap-2">
            <label className="grid gap-1 text-sm">
              Report
              <select
                className={inputClass}
                aria-label="Payroll report type"
                value={reportKind}
                onChange={(event) => {
                  setReportKind(event.target.value as ReportKind);
                  setReportOffset(0);
                }}
              >
                {Object.entries(REPORT_NAMES).map(([kind, name]) => (
                  <option key={kind} value={kind}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {reportKind === "summary" && (
              <>
                <label className="grid gap-1 text-sm">
                  Salary category
                  <select
                    className={inputClass}
                    value={reportCategory}
                    onChange={(event) => {
                      setReportCategory(event.target.value);
                      setReportOffset(0);
                    }}
                  >
                    <option value="">All categories</option>
                    {PAYROLL_CATEGORIES.map((item) => (
                      <option value={item} key={item}>
                        {label(item)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="grid gap-1 text-sm">
                  Payment status
                  <select
                    className={inputClass}
                    value={reportPayment}
                    onChange={(event) => {
                      setReportPayment(event.target.value);
                      setReportOffset(0);
                    }}
                  >
                    <option value="">All statuses</option>
                    {["approved", "partially_paid", "paid", "historical"].map((item) => (
                      <option value={item} key={item}>
                        {label(item)}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
          </div>
          <Alert error={reports.error} />
          {permissions.includes("export") && (
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => void exportReport(false)}>
                Download Excel
              </Button>
              <Button variant="outline" disabled={busy} onClick={() => void exportReport(true)}>
                Print or save PDF
              </Button>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr>
                  {reportTable(reportKind, []).columns.map((column) => (
                    <th className="p-2" key={column}>
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {reportTable(reportKind, reports.data ?? []).rows.map((row, index) => (
                  <tr key={index} className="border-t">
                    {row.map((cell, column) => (
                      <td key={column} className="p-2">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {reports.data?.length === 0 && (
            <p className="text-sm">No report records match this period and filters.</p>
          )}
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={reportOffset === 0}
              onClick={() => setReportOffset(reportOffset - 100)}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={(reports.data?.length ?? 0) < 100}
              onClick={() => setReportOffset(reportOffset + 100)}
            >
              Next
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

function AllocationForm({
  employee,
  period,
  sites,
  submit,
}: {
  employee: string;
  period: string;
  sites: { id: string; name: string }[];
  submit: (action: string, payload: Record<string, Json>) => Promise<void>;
}) {
  return (
    <PayrollForm
      title="Allocate project costs"
      submit={(data) => {
        const method = field(data, "basis");
        const rows = sites.flatMap((project) => {
          const raw = field(data, project.id);
          if (!raw) return [];
          const weight = method === "hours" ? String(Math.round(Number(raw) * 60)) : rupees(raw);
          return [{ projectId: project.id, weight }];
        });
        return submit("allocate", { employeeId: employee, month: period, method, rows });
      }}
    >
      <Control
        label="Allocation basis"
        name="basis"
        options={[
          { value: "fixed", label: "Fixed amount (BDT)" },
          { value: "percentage", label: "Percentage" },
          { value: "hours", label: "Approved working hours" },
        ]}
      />
      {sites.map((project) => (
        <Control
          key={project.id}
          label={project.name}
          name={project.id}
          type="number"
          step="any"
          required={false}
        />
      ))}
      <p className="text-sm text-muted-foreground">
        Leave a project blank to exclude it. Recalculate after saving allocations.
      </p>
    </PayrollForm>
  );
}
