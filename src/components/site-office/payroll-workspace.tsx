import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { ArrowRight, CalendarDays, Check, CircleHelp } from "lucide-react";

import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { requestPayroll, usePayrollAccess, usePayrollScope } from "@/lib/payroll/api";
import { PAYROLL_CATEGORIES } from "@/lib/payroll/calculation";
import { field, rupees } from "@/lib/payroll/form-values";
import { formatMoney } from "@/lib/payroll/money";
import { salaryMethodName, type SalaryRevision } from "@/lib/payroll/presentation";
import { runPayroll, runPayrollBatch } from "@/lib/payroll/payroll.functions";
import { downloadBlob, fetchEmployees, fetchStaff, fetchTeams, soKeys } from "@/lib/site-office";
import { useSiteOffice } from "./context";
import { Control, GrantForm, PayrollForm, PolicyForm, StructureForm } from "./payroll-forms";
import { PayrollImport, type NewImportEmployee } from "./payroll-import";
import { DailyPayroll, PayrollFigures, PayrollStatus } from "./payroll-presentation";
import { Empty, PageTitle, Stat, inputClass } from "./ui";

type PayrollSection = "overview" | "employees" | "payroll" | "adjustments" | "reports" | "settings";
type RosterFilter = "all" | "missing" | "draft" | "approved" | "unpaid" | "paid" | "uncalculated";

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
  structures: SalaryRevision[];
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

export function PayrollWorkspace({
  initialEmployee,
  initialMonth,
}: {
  initialEmployee?: string;
  initialMonth?: string;
}) {
  const { site, sites, now } = useSiteOffice();
  const access = usePayrollAccess();
  const scope = usePayrollScope();
  const cache = useQueryClient();
  const [month, setMonth] = useState(initialMonth ?? now.date.slice(0, 7));
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [team, setTeam] = useState("");
  const [category, setCategory] = useState("");
  const [tab, setTab] = useState<PayrollSection>(initialEmployee ? "payroll" : "overview");
  const [rosterFilter, setRosterFilter] = useState<RosterFilter>("all");
  const [employeePanel, setEmployeePanel] = useState<"roster" | "import">("roster");
  const [paymentShortcut, setPaymentShortcut] = useState(false);
  const employeeDetail = useRef<HTMLElement>(null);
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
  const showsRoster =
    tab === "payroll" ||
    tab === "adjustments" ||
    (tab === "employees" && employeePanel === "roster");
  const showImport = tab === "employees" && employeePanel === "import";
  const hasReports = permissions.includes("reports");
  const directory = useQuery({
    queryKey: [...scope, "monthDirectory", period],
    queryFn: async () => {
      const all: Employee[] = [];
      for (let offset = 0; ; offset += 100) {
        const response = await requestPayroll<{ workers: Employee[] }>(id, "list", {
          month: period,
          offset,
        });
        all.push(...response.workers);
        if (response.workers.length < 100) return all;
      }
    },
    enabled: canView && (tab === "overview" || (showsRoster && rosterFilter !== "all")),
    staleTime: 30_000,
    gcTime: 0,
  });
  const advancesThisMonth = useQuery({
    queryKey: [...scope, "monthlyAdvances", period],
    queryFn: async () => {
      let issued = 0n;
      let count = 0;
      for (let offset = 0; ; offset += 100) {
        const rows = await requestPayroll<Register[]>(id, "report", {
          month: period,
          kind: "advances",
          offset,
        });
        for (const row of rows) {
          if (row.detail !== "Issued advance" || row.amount === null) continue;
          issued += BigInt(row.amount);
          count++;
        }
        if (rows.length < 100) return { issued: issued.toString(), count };
      }
    },
    enabled: canView && hasReports && tab === "overview",
    gcTime: 0,
  });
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
    enabled: canView && showsRoster && rosterFilter === "all",
    gcTime: 0,
  });
  const teams = useQuery({
    queryKey: [...scope, "teamOptions"],
    queryFn: () => fetchTeams(id),
    enabled: canView && showsRoster,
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
    enabled: canView && tab === "overview",
    gcTime: 0,
  });
  const detail = useQuery({
    queryKey: [...scope, "employee", employee, period],
    queryFn: () => requestPayroll<Detail>(id, "employee", { employeeId: employee, month: period }),
    enabled: canView && !!employee && showsRoster,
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
    enabled: canView && permissions.includes("import") && showImport,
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
  const directoryWorkers = directory.data ?? [];
  const matchingWorkers = directoryWorkers.filter((item) => {
    const query = search.toLowerCase().trim();
    if (
      query &&
      !item.full_name.toLowerCase().includes(query) &&
      !item.employee_code.toLowerCase().includes(query)
    )
      return false;
    if (team && item.team_id !== team) return false;
    if (category && item.category !== category) return false;
    if (rosterFilter === "missing") return item.category === null;
    if (rosterFilter === "uncalculated") return item.category !== null && item.status === null;
    if (rosterFilter === "unpaid")
      return ["approved", "partially_paid"].includes(item.status ?? "");
    if (rosterFilter === "approved")
      return ["approved", "partially_paid", "paid"].includes(item.status ?? "");
    return item.status === rosterFilter;
  });
  const visibleWorkers =
    rosterFilter === "all"
      ? workers.data?.workers
      : matchingWorkers.slice(page * 100, (page + 1) * 100);
  const rosterQuery = rosterFilter === "all" ? workers : directory;
  const worker =
    workers.data?.workers.find((item) => item.id === employee) ??
    directoryWorkers.find((item) => item.id === employee);
  const missingCount = directory.data?.filter((item) => item.category === null).length;
  const workerCount = directory.data?.length;
  const openSection = (next: PayrollSection, filter: RosterFilter = "all") => {
    setTab(next);
    setRosterFilter(filter);
    setEmployeePanel("roster");
    setPage(0);
    setConfirming(false);
    setPaymentShortcut(false);
    setMessage("");
  };
  const openRoster = (next: PayrollSection, filter: RosterFilter = "all") => {
    setEmployee(null);
    setSearch("");
    setTeam("");
    setCategory("");
    openSection(next, filter);
  };
  const openImport = () => {
    openSection("employees");
    setEmployeePanel("import");
  };
  const unpaid = current ? (BigInt(current.net) - BigInt(current.paid)).toString() : null;
  const activity = detail.data;
  const siteNames = new Map(sites.map((project) => [project.id, project.name]));

  const submit = async (operation: string, payload: Record<string, Json>) => {
    await requestPayroll(id, operation, payload);
    await cache.invalidateQueries({ queryKey: scope });
  };

  const createImportEmployee = async ({ name, code, type, designation }: NewImportEmployee) => {
    const roster = await fetchEmployees(id);
    const normalize = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
    if (roster.some((person) => normalize(person.employee_code) === normalize(code)))
      throw new Error(
        "This employee code is in use. Match the existing employee or enter a unique code.",
      );
    if (roster.some((person) => normalize(person.full_name) === normalize(name)))
      throw new Error(
        "An employee with this name already exists at the site. Review the roster and match by employee code.",
      );
    const { data, error } = await supabase
      .from("employees")
      .insert({
        site_id: id,
        full_name: name,
        employee_code: code,
        designation,
        employment_type: type,
      })
      .select("id, full_name, employee_code")
      .single();
    if (error?.code === "23505")
      throw new Error(
        "This employee code is in use. Match the existing employee or enter a unique code.",
      );
    if (error?.code === "42501")
      throw new Error("You do not have permission to create employees at this site.");
    if (error) throw new Error("Could not save the employee. Check the connection and try again.");
    void cache.invalidateQueries({ queryKey: soKeys.employees(id) });
    return { id: data.id, name: data.full_name, code: data.employee_code };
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
    { value: "overview", text: "Overview", show: true },
    { value: "employees", text: "Employees", show: true },
    { value: "payroll", text: "Monthly Payroll", show: true },
    { value: "adjustments", text: "Advances & Adjustments", show: true },
    { value: "reports", text: "Reports", show: hasReports },
    { value: "settings", text: "Settings", show: true },
  ] as const;
  const attentionCount =
    missingCount === undefined || overview.data === undefined
      ? undefined
      : missingCount + overview.data.drafts;
  const openPayments = () => {
    openRoster("payroll", "unpaid");
    setPaymentShortcut(true);
  };

  return (
    <section className="space-y-4">
      <PageTitle
        title="Salary & Payroll"
        description="Manage employee salaries, run payroll and record payments."
      />
      <div
        className="grid grid-cols-2 gap-1 rounded-xl border bg-muted/50 p-1.5 sm:grid-cols-3 xl:grid-cols-6"
        role="navigation"
        aria-label="Payroll sections"
      >
        {visibleTabs
          .filter((item) => item.show)
          .map((item) => (
            <Button
              key={item.value}
              type="button"
              variant={tab === item.value ? "default" : "outline"}
              aria-current={tab === item.value ? "page" : undefined}
              className="h-auto min-h-11 whitespace-normal px-2 text-center leading-tight"
              onClick={() => openSection(item.value)}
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
      {!showImport && tab !== "settings" && (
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
      {tab === "overview" && (
        <div className="space-y-5">
          <Alert error={overview.error ?? directory.error ?? advancesThisMonth.error} />
          <div className="rounded-xl border bg-card p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">This month’s payroll</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Choose a total to see the employees or records behind it.
                </p>
              </div>
              <Button onClick={() => openRoster("payroll")}>
                {overview.data?.drafts ? "Resume monthly payroll" : "Open monthly payroll"}{" "}
                <ArrowRight className="size-4" />
              </Button>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-4">
              {(
                [
                  [
                    "Estimated salary",
                    overview.data && money(overview.data.estimated),
                    () => openRoster("payroll", "draft"),
                    "Saved draft calculations",
                  ],
                  [
                    "Total approved salary",
                    overview.data && money(overview.data.payable),
                    () => openRoster("payroll", "approved"),
                    "Approved and ready to pay",
                  ],
                  [
                    "Paid salary",
                    overview.data && money(overview.data.paid),
                    () =>
                      hasReports
                        ? (openSection("reports"), setReportKind("payments"), setReportOffset(0))
                        : openRoster("payroll", "approved"),
                    "Payments against this payroll month",
                  ],
                  [
                    "Unpaid salary",
                    overview.data && money(overview.data.outstanding),
                    openPayments,
                    "Approved amount still due",
                  ],
                  [
                    "Total employees",
                    workerCount,
                    () => openRoster("employees"),
                    "Employees in the monthly roster",
                  ],
                  [
                    "Missing salary information",
                    missingCount,
                    () => openRoster("employees", "missing"),
                    "Set up salary details",
                  ],
                  [
                    "Pending approvals",
                    overview.data?.drafts,
                    () => openRoster("payroll", "draft"),
                    "Check figures before approval",
                  ],
                  ...(hasReports
                    ? [
                        [
                          "Salary advances",
                          advancesThisMonth.data && money(advancesThisMonth.data.issued),
                          () => {
                            openSection("reports");
                            setReportKind("advances");
                            setReportOffset(0);
                          },
                          "Advances issued this month",
                        ] as const,
                      ]
                    : []),
                  ...(overview.data?.projectExpense != null
                    ? [
                        [
                          "Approved project expense",
                          money(overview.data.projectExpense),
                          () => {
                            openSection("reports");
                            setReportKind("projects");
                            setReportOffset(0);
                          },
                          "Salary costs assigned to this site",
                        ] as const,
                      ]
                    : []),
                ] as const
              ).map(([label, value, action, hint]) => (
                <button
                  key={label}
                  type="button"
                  className="min-w-0 rounded-lg text-left [&_p]:break-words"
                  onClick={action}
                >
                  <Stat label={label} value={value ?? "—"} hint={hint} interactive />
                </button>
              ))}
            </div>
          </div>
          <section className="rounded-xl border bg-card p-4 sm:p-5">
            <h2 className="flex items-center gap-2 font-semibold">
              <CircleHelp className="size-4 text-primary" /> What needs attention
              {attentionCount !== undefined ? ` (${attentionCount} tasks)` : ""}
            </h2>
            {missingCount ? (
              <Button variant="link" onClick={() => openRoster("employees", "missing")}>
                Set up salaries for {missingCount} employees
              </Button>
            ) : null}
            {!!overview.data?.drafts && (
              <Button variant="link" onClick={() => openRoster("payroll", "draft")}>
                Review {overview.data.drafts} payroll drafts
              </Button>
            )}
            {attentionCount === 0 && (
              <p className="mt-2 text-sm text-muted-foreground">
                No missing salary settings or saved drafts for this month.
              </p>
            )}
            {attentionCount === undefined && !directory.isError && !overview.isError && (
              <p role="status" className="mt-2 text-sm text-muted-foreground">
                Checking the monthly roster…
              </p>
            )}
          </section>
          <section className="rounded-xl border bg-card p-4 sm:p-5">
            <h2 className="mb-3 font-semibold">Quick actions</h2>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => openRoster("payroll")}>
                Calculate salaries
              </Button>
              {permissions.includes("import") && (
                <Button variant="outline" onClick={openImport}>
                  Import salaries
                </Button>
              )}
              <Button variant="outline" onClick={() => openRoster("employees")}>
                Manage employee salaries
              </Button>
              {permissions.includes("advances") && (
                <Button variant="outline" onClick={() => openRoster("adjustments")}>
                  Record an advance
                </Button>
              )}
              {permissions.includes("payments") && (
                <Button variant="outline" onClick={openPayments}>
                  Record a payment
                </Button>
              )}
              {hasReports && (
                <Button
                  variant="outline"
                  onClick={() => {
                    openSection("reports");
                    setReportKind("summary");
                    setReportOffset(0);
                  }}
                >
                  View reports
                </Button>
              )}
            </div>
          </section>
        </div>
      )}
      {tab === "employees" && permissions.includes("import") && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3">
          <h2 className="font-semibold">{showImport ? "Import salaries" : "Employee salaries"}</h2>
          <Button
            variant="outline"
            onClick={showImport ? () => setEmployeePanel("roster") : openImport}
          >
            {showImport ? "Back to employees" : "Excel import"}
          </Button>
        </div>
      )}
      {tab === "payroll" && (
        <PayrollGuide
          selected={!!employee && detail.isSuccess}
          configured={
            activity?.structures.some((item) => item.effective_from.slice(0, 7) <= month) ?? false
          }
          calculated={!!current}
          approved={!!payable}
          paid={current?.status === "paid"}
          historical={current?.status === "historical"}
          issues={current?.calculation.issues?.length ?? liveEstimate.data?.issueCount ?? 0}
          open={(section) => openSection(section)}
          hasReports={hasReports}
          canCalculate={permissions.includes("generate")}
          canApprove={permissions.includes("approve")}
          canPay={permissions.includes("payments")}
        />
      )}
      {showsRoster && (
        <>
          {tab === "adjustments" && (
            <p className="rounded-lg border bg-card p-3 text-sm">
              Choose an employee to record a salary advance, add extra pay or deduct an amount.
            </p>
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
            <label className="grid gap-1 text-sm">
              Payroll status
              <select
                className={inputClass}
                value={rosterFilter}
                onChange={(event) => {
                  setRosterFilter(event.target.value as RosterFilter);
                  setPage(0);
                }}
              >
                <option value="all">All employees</option>
                <option value="missing">Salary information missing</option>
                <option value="uncalculated">Ready to calculate</option>
                <option value="draft">Pending approvals</option>
                <option value="approved">All approved salaries</option>
                <option value="unpaid">Unpaid or partly paid</option>
                <option value="paid">Paid</option>
              </select>
            </label>
            {tab === "payroll" && permissions.includes("generate") && rosterFilter === "all" && (
              <Button
                variant={employee ? "outline" : "default"}
                disabled={busy}
                onClick={() => void generateFiltered()}
              >
                Generate all matching drafts
              </Button>
            )}
          </div>
          <Alert error={rosterQuery.error} />
          {rosterQuery.isPending && <p role="status">Loading employees…</p>}
          {rosterQuery.isSuccess && !visibleWorkers?.length && (
            <Empty title="No employees match">
              <p>Try another status, team, category or search term.</p>
            </Empty>
          )}
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {visibleWorkers?.map((person) => (
              <li key={person.id}>
                <button
                  type="button"
                  onClick={() => {
                    setEmployee(person.id);
                    setConfirming(false);
                    window.requestAnimationFrame(() => {
                      employeeDetail.current?.focus({ preventScroll: true });
                      employeeDetail.current?.scrollIntoView({ block: "start" });
                    });
                  }}
                  aria-pressed={person.id === employee}
                  className="w-full rounded-md border bg-card p-3 text-left aria-pressed:border-primary"
                >
                  <span className="block font-medium">{person.full_name}</span>
                  <span className="block text-sm text-muted-foreground">
                    {person.employee_code}
                    {person.designation ? ` · ${person.designation}` : ""}
                  </span>
                  <span className="mt-1 block">
                    <PayrollStatus status={person.status} configured={!!person.category} />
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
              disabled={
                rosterFilter === "all"
                  ? (visibleWorkers?.length ?? 0) < 100
                  : (page + 1) * 100 >= matchingWorkers.length
              }
              onClick={() => setPage(page + 1)}
            >
              Next
            </Button>
          </div>
          {employee && (
            <section
              key={`${employee}/${period}`}
              aria-label="Employee payroll"
              ref={employeeDetail}
              tabIndex={-1}
              className="scroll-mt-20 space-y-3 rounded-xl border bg-card p-3 sm:p-4"
            >
              <h2 className="text-lg font-semibold">{worker?.full_name ?? "Employee payroll"}</h2>
              <Alert error={detail.error} />
              {detail.isPending && <p role="status">Loading employee salary information…</p>}
              <Alert error={liveEstimate.error} />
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
                            {current.status === "draft"
                              ? "Estimated payable"
                              : current.status === "historical"
                                ? "Imported payable"
                                : "Approved salary"}
                          </p>
                          <p className="font-semibold">{money(current.net)}</p>
                        </div>
                        <div>
                          <p className="text-sm text-muted-foreground">Paid so far</p>
                          <p>
                            {current.status === "historical" ? "Not recorded" : money(current.paid)}
                          </p>
                        </div>
                        <div>
                          <p className="text-sm text-muted-foreground">Still to pay</p>
                          <p>{payable ? money(unpaid) : "—"}</p>
                        </div>
                      </div>
                      <details className="rounded-lg border p-3">
                        <summary className="cursor-pointer py-1 text-sm font-medium">
                          How this salary was calculated
                        </summary>
                        <PayrollFigures
                          items={breakdownNames.map((name) => [
                            name === "gross"
                              ? "Total before deductions"
                              : name === "regular"
                                ? "Regular earnings"
                                : label(name),
                            money(current.calculation[name]),
                          ])}
                        />
                      </details>
                      {current.calculation.issues?.length ? (
                        <aside
                          className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"
                          role="alert"
                        >
                          <p className="font-medium">
                            Resolve these items before approving payroll
                          </p>
                          <ul className="mt-2 list-inside list-disc text-destructive">
                            {current.calculation.issues.map((issue) => (
                              <li key={issue}>{issue}</li>
                            ))}
                          </ul>
                          <p className="mt-2">
                            Update the employee’s salary, attendance or payroll settings, then
                            recalculate the draft.
                          </p>
                        </aside>
                      ) : null}
                      {current.calculation.days?.length ? (
                        <DailyPayroll
                          days={current.calculation.days}
                          dateLabel={(date) =>
                            worker ? (
                              <Link
                                className="text-primary underline"
                                to="/site-office/day"
                                search={{ date, q: worker.employee_code }}
                              >
                                {date}
                              </Link>
                            ) : (
                              date
                            )
                          }
                        />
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
                    {tab === "payroll" &&
                      permissions.includes("generate") &&
                      (!current || draft) && (
                        <Button disabled={busy} onClick={() => void calculate()}>
                          {current ? "Recalculate draft" : "Generate draft"}
                        </Button>
                      )}
                    {tab === "payroll" &&
                      permissions.includes("approve") &&
                      draft &&
                      !current.calculation.issues?.length &&
                      (confirming ? (
                        <div className="grid gap-2 rounded-lg border p-3">
                          <p className="text-sm">
                            Approval locks the salary calculation. Check the amount and hours before
                            confirming.
                          </p>
                          <div className="flex flex-wrap gap-2">
                            <Button disabled={busy} onClick={() => void calculate(true)}>
                              Confirm approval and lock
                            </Button>
                            <Button
                              variant="outline"
                              disabled={busy}
                              onClick={() => setConfirming(false)}
                            >
                              Cancel
                            </Button>
                          </div>
                        </div>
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
                  {tab === "employees" && permissions.includes("structures") && (
                    <StructureForm key={employee} employeeId={employee} submit={submit} />
                  )}
                  {tab === "payroll" &&
                    !current &&
                    !activity.structures.some(
                      (item) => item.effective_from.slice(0, 7) <= month,
                    ) && (
                      <div className="rounded-lg border p-3 text-sm">
                        <p>
                          No salary revision at this site applies to the selected month. Review the
                          employee’s salary setup; transferred employees may have a revision at
                          another site.
                        </p>
                        <Button variant="link" onClick={() => openSection("employees")}>
                          Review salary setup
                        </Button>
                      </div>
                    )}
                  <details className="rounded border p-2">
                    <summary className="cursor-pointer">Salary revision history</summary>
                    <ul className="space-y-1 text-sm">
                      {activity.structures.map((revision) => (
                        <li key={revision.id}>
                          {revision.effective_from} · {label(revision.category)} ·{" "}
                          {salaryMethodName(revision.method)} · {money(revision.monthly_basic)}
                        </li>
                      ))}
                    </ul>
                  </details>
                  {tab === "adjustments" &&
                    permissions.includes("adjustments") &&
                    (!current || draft) && (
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
                  {tab === "adjustments" &&
                    payable &&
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
                  {tab === "adjustments" && permissions.includes("advances") && (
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
                  {tab === "payroll" && permissions.includes("adjustments") && draft && (
                    <AllocationForm
                      employee={employee}
                      period={period}
                      sites={sites}
                      submit={submit}
                    />
                  )}
                  {tab === "payroll" &&
                    permissions.includes("payments") &&
                    payable &&
                    unpaid !== "0" && (
                      <PayrollForm
                        key={employee}
                        title="Record a salary payment"
                        open={paymentShortcut}
                        button="Record payment"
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
                        tab === "payroll" &&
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
      {showImport && permissions.includes("import") && (
        <>
          <Alert error={importEmployees.error} />
          {importEmployees.isPending && <p role="status">Loading the employee roster…</p>}
          {importEmployees.data && (
            <PayrollImport
              key={id}
              currentMonth={now.date.slice(0, 7)}
              canImportStructures={permissions.includes("structures")}
              createEmployee={canView ? createImportEmployee : undefined}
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
          <ReportResults kind={reportKind} records={reports.data ?? []} />
          {reports.isPending && <p role="status">Loading report…</p>}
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

function PayrollGuide({
  selected,
  configured,
  calculated,
  approved,
  paid,
  historical,
  issues,
  open,
  hasReports,
  canCalculate,
  canApprove,
  canPay,
}: {
  selected: boolean;
  configured: boolean;
  calculated: boolean;
  approved: boolean;
  paid: boolean;
  historical: boolean;
  issues: number;
  open: (section: PayrollSection) => void;
  hasReports: boolean;
  canCalculate: boolean;
  canApprove: boolean;
  canPay: boolean;
}) {
  const current = !configured && !calculated ? 0 : !calculated ? 1 : !approved ? 4 : 5;
  const steps = [
    ["Set up employee salaries", "employees"],
    ["Review attendance and working hours", null],
    ["Review allowances, advances and deductions", "adjustments"],
    ["Calculate salaries", null],
    ["Review and approve payroll", null],
    ["Record payments and download salary sheets", hasReports ? "reports" : null],
  ] as const;
  const complete = [configured, approved, approved, calculated, approved, paid];
  const next = !selected
    ? canCalculate
      ? "Choose an employee to see their progress, or calculate drafts for the matching roster."
      : "Choose an employee to see their payroll progress."
    : historical
      ? "This salary was imported for reference. Open the salary slip or browse another month."
      : paid
        ? "Salary is fully paid. Open Reports or print the salary slip from the employee’s payroll."
        : approved
          ? canPay
            ? "The salary is approved. Record each payment when it is made."
            : "The salary is approved. Ask a payroll administrator to record payments."
          : issues
            ? `Review ${issues} flagged items in the employee details before approving.`
            : !configured && !calculated
              ? "Start by reviewing the employee’s salary settings."
              : !calculated
                ? canCalculate
                  ? "Check working hours and adjustments, then generate a draft."
                  : "Ask a payroll administrator to calculate this salary."
                : canApprove
                  ? "Review the saved draft and its daily earnings before approving."
                  : "The draft is ready for a payroll approver to review.";
  return (
    <section className="rounded-xl border bg-card p-4 sm:p-5" aria-label="Monthly payroll guide">
      <h2 className="flex items-center gap-2 font-semibold">
        <CalendarDays className="size-4 text-primary" /> Monthly payroll checklist
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">{next}</p>
      <ol className="mt-4 grid grid-cols-2 gap-2 xl:grid-cols-3">
        {steps.map(([text, section], index) => {
          const done = selected && !!complete[index];
          const active = selected && !historical && !done && current === index;
          return (
            <li
              key={text}
              aria-current={active ? "step" : undefined}
              className="flex min-w-0 items-start gap-2 rounded-lg border p-2.5 aria-[current=step]:border-primary aria-[current=step]:bg-brand-soft"
            >
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold">
                {done ? (
                  <Check className="size-4 text-success" aria-label="Completed" />
                ) : (
                  index + 1
                )}
              </span>
              <div className="min-w-0 self-center">
                {section ? (
                  <button
                    className="text-left text-sm font-medium hover:underline"
                    type="button"
                    onClick={() => open(section)}
                  >
                    {text}
                  </button>
                ) : index === 1 ? (
                  <Link className="text-sm font-medium hover:underline" to="/site-office/day">
                    {text}
                  </Link>
                ) : (
                  <span className="text-sm font-medium">{text}</span>
                )}
                {active && <p className="text-xs text-primary">Next step</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function ReportResults({ kind, records }: { kind: ReportKind; records: Report[] }) {
  if (!records.length) return null;
  const { columns, rows } = reportTable(kind, records);
  return (
    <>
      <ul className="grid gap-2 lg:hidden" aria-label="Report records">
        {rows.map((row, i) => (
          <li key={i} className="min-w-0 rounded-lg border bg-card p-3 text-sm">
            <details>
              <summary className="cursor-pointer break-words font-medium">
                {row[0]} · {row[1]}
                <span className="mt-1 block font-normal text-muted-foreground">
                  {kind === "summary" ? `${row[3]} · BDT ${row[5]}` : `${row[2]} · ${row[3]}`}
                </span>
              </summary>
              <dl className="mt-2 grid grid-cols-2 gap-2">
                {row.slice(2).map((value, index) => (
                  <div key={columns[index + 2]} className="min-w-0">
                    <dt className="text-xs text-muted-foreground">{columns[index + 2]}</dt>
                    <dd className="break-words">{value || "—"}</dd>
                  </div>
                ))}
              </dl>
            </details>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto rounded-lg border bg-card lg:block">
        <table className="w-full text-left text-sm">
          <thead className="bg-muted/50">
            <tr>
              {columns.map((column) => (
                <th scope="col" className="p-3" key={column}>
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index} className="border-t">
                {row.map((cell, column) => (
                  <td key={column} className="p-3">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
