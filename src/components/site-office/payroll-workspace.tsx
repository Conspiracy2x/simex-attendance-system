import { combinedWorkbook } from "@/lib/combined-workbook";
import { loadMonthlyAttendance } from "@/lib/monthly-attendance";
import { attendanceWorkbook, salaryWorkbook, type SalaryRecord } from "@/lib/monthly-workbooks";
import { withPayroll } from "@/integrations/supabase/payroll-database";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { downloadReportWorkbook, reportDuration, reportTotals } from "@/lib/report-workbook";
import { formatDuration } from "@/lib/attendance-rules";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { ArrowRight, CalendarDays, Settings2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import {
  requestPartialSalaryImport,
  requestPayroll,
  requestPayrollRegister,
  requestSalaryEligibility,
  type SalaryEligibility,
  useEligibilityHistory,
  usePayrollAccess,
  usePayrollScope,
} from "@/lib/payroll/api";
import { PAYROLL_CATEGORIES } from "@/lib/payroll/calculation";
import { field, rupees } from "@/lib/payroll/form-values";
import { formatMoney } from "@/lib/payroll/money";
import type { SavedPayrollPolicy } from "@/lib/payroll/policy-settings";
import { salaryMethodName, type SalaryRevision } from "@/lib/payroll/presentation";
import { runPayroll, runPayrollBatch } from "@/lib/payroll/payroll.functions";
import { fetchEmployees, fetchStaff, fetchTeams, friendlyError, soKeys } from "@/lib/site-office";
import { useSiteOffice } from "./context";
import { fetchHistoricalSalaryTotals } from "@/lib/reviewed-attendance";
import { HistoricalAttendanceLink } from "./historical-attendance-link";
import { Control, GrantForm, PayrollActionDialog, StructureForm } from "./payroll-forms";
import { PayrollImport, type NewImportEmployee } from "./payroll-import";
import { PayrollPolicies } from "./payroll-policies";
import { DailyPayroll, PayrollFigures, SalaryPeriods } from "./payroll-presentation";
import { Empty, Notice, PageTitle, Stat, inputClass } from "./ui";
import { EligibilityEditor, EligibilityHistory, FixedAbsenceReview } from "./salary-eligibility";
import { SalaryRegister, type SalaryRegisterWorker as Employee } from "./salary-register";

type PayrollSection = "overview" | "employees" | "payroll" | "reports" | "settings";
type RosterFilter =
  | "all"
  | "historical"
  | "missing"
  | "draft"
  | "approved"
  | "unpaid"
  | "paid"
  | "uncalculated"
  | "configured";

type Liability = {
  id: string;
  site_id?: string;
  scope_sites?: string[];
  month: string;
  status: string;
  revision: number;
  input_hash?: string;
  net: string;
  paid: string;
  calculation: {
    issues?: string[];
    regular?: string;
    overtime?: string;
    allowances?: string;
    deductions?: string;
    gross?: string;
    fixedEarnings?: string;
    hourlyEarnings?: string;
    unauthorizedDeductions?: string;
    days?: Record<string, string | number>[];
  };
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
                row.status === "historical" ? "Imported historical salary" : label(row.status),
                row.calculation.gross == null ? "" : formatMoney(BigInt(row.calculation.gross)),
                formatMoney(BigInt(row.net)),
                row.status === "historical" && BigInt(row.paid) === 0n
                  ? ""
                  : formatMoney(BigInt(row.paid)),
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
      {friendlyError(error)}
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
  const { site, now } = useSiteOffice();
  const access = usePayrollAccess();
  const scope = usePayrollScope();
  const cache = useQueryClient();
  const [month, setMonth] = useState(initialMonth ?? now.date.slice(0, 7));
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [team, setTeam] = useState("");
  const [category, setCategory] = useState("");
  const [tab, setTab] = useState<PayrollSection>("payroll");
  const [eligibilityFilter, setEligibilityFilter] = useState("all");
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
  const showsRoster = tab === "payroll" || (tab === "employees" && employeePanel === "roster");
  const showImport = tab === "employees" && employeePanel === "import";
  const hasReports = permissions.includes("reports");
  const eligibility = useQuery({
    queryKey: [...scope, "salaryEligibility", now.date],
    queryFn: () =>
      requestSalaryEligibility<Record<string, SalaryEligibility | null>>(id, "list", {
        effectiveFrom: now.date,
      }),
    enabled: canView && showsRoster,
    gcTime: 0,
    retry: false,
  });
  const eligibilityHistory = useEligibilityHistory(
    id,
    employee ?? "",
    canView && !!employee && tab === "employees",
  );
  const fullRoster =
    tab === "payroll" ||
    rosterFilter !== "all" ||
    eligibilityFilter !== "all" ||
    (tab === "employees" && permissions.includes("structures"));
  const directory = useQuery({
    queryKey: [...scope, "monthDirectory", period],
    queryFn: async () => {
      const all: Employee[] = [];
      for (let offset = 0; ; offset += 100) {
        const response = await requestPayrollRegister<{ workers: Employee[] }>({
          p_site: id,
          p_month: period,
          p_offset: offset,
        });
        all.push(...response.workers);
        if (response.workers.length < 100) return all;
      }
    },
    enabled: canView && (tab === "overview" || (showsRoster && fullRoster)),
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
      requestPayrollRegister<{ workers: Employee[] }>({
        p_site: id,
        p_month: period,
        p_offset: page * 100,
        p_search: search,
        ...(team ? { p_team: team } : {}),
        ...(category ? { p_category: category } : {}),
      }),
    enabled: canView && showsRoster && !fullRoster,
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
      }>(id, "overview", { month: period }),
    enabled: canView && (tab === "overview" || tab === "payroll"),
    gcTime: 0,
  });
  const registerTotals = useQuery({
    queryKey: [...scope, "registerTotals", period],
    queryFn: () =>
      requestPayrollRegister<{
        gross: string | null;
        deductions: string | null;
        net: string | null;
      }>({ p_site: id, p_month: period, p_summary: true }),
    enabled: canView && tab === "payroll",
  });
  const historicalTotals = useQuery({
    queryKey: [...scope, "historical-totals", period],
    queryFn: () => fetchHistoricalSalaryTotals(id, period),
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
    queryFn: () => requestPayroll<SavedPayrollPolicy[]>(id, "policy_list"),
    enabled: canView && (tab === "settings" || tab === "payroll"),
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
      (!current || current.status === "draft" || current.status === "historical"),
    refetchInterval: 60_000,
    retry: false,
    gcTime: 0,
  });
  const draftOutdated =
    current?.status === "draft" &&
    !!liveEstimate.data?.inputFingerprint &&
    !!current.input_hash &&
    liveEstimate.data.inputFingerprint !== current.input_hash;
  function changeMonth(value: string) {
    if (!value) return;
    setMonth(value);
    setPage(0);
    setReportOffset(0);
    setConfirming(false);
  }
  function stepMonth(delta: number) {
    const date = new Date(`${period}T00:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + delta);
    changeMonth(date.toISOString().slice(0, 7));
  }
  const draft = current?.status === "draft";
  const payable = current && ["approved", "partially_paid", "paid"].includes(current.status);
  const directoryWorkers = directory.data ?? [];
  const matchingWorkers = useMemo(() => {
    const query = search.toLowerCase().trim();
    return (directory.data ?? []).filter((item) => {
      if (
        query &&
        !item.full_name.toLowerCase().includes(query) &&
        !item.employee_code.toLowerCase().includes(query) &&
        !(item.staff_type ?? "").toLowerCase().includes(query) &&
        !item.designation.toLowerCase().includes(query)
      )
        return false;
      if (team && item.team_id !== team) return false;
      if (category && item.category !== category) return false;
      const flag = eligibility.data?.[item.id]?.eligible;
      if (
        eligibilityFilter !== "all" &&
        (!eligibility.isSuccess ||
          (eligibilityFilter === "review" ? flag != null : flag !== (eligibilityFilter === "yes")))
      )
        return false;
      if (rosterFilter === "all") return true;
      if (rosterFilter === "missing") return item.category === null;
      if (rosterFilter === "configured") return item.category !== null;
      if (rosterFilter === "uncalculated") return item.category !== null && item.status === null;
      if (rosterFilter === "unpaid")
        return ["approved", "partially_paid"].includes(item.status ?? "");
      if (rosterFilter === "approved")
        return ["approved", "partially_paid", "paid"].includes(item.status ?? "");
      return item.status === rosterFilter;
    });
  }, [
    directory.data,
    search,
    team,
    category,
    rosterFilter,
    eligibilityFilter,
    eligibility.data,
    eligibility.isSuccess,
  ]);
  const visibleWorkers = useMemo(
    () =>
      !fullRoster ? workers.data?.workers : matchingWorkers.slice(page * 100, (page + 1) * 100),
    [fullRoster, workers.data?.workers, matchingWorkers, page],
  );
  const rosterQuery = !fullRoster ? workers : directory;
  const worker =
    workers.data?.workers.find((item) => item.id === employee) ??
    directoryWorkers.find((item) => item.id === employee);
  const missingCount = directory.data?.filter((item) => item.category === null).length;
  const workerCount = directory.data?.length;
  const showPolicyStatus = policies.isSuccess
    ? Boolean(
        policies.data
          .filter((policy) => policy.effective_from.slice(0, 7) <= month)
          .sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0]?.confirmed_at,
      )
    : undefined;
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

  const submit = async (operation: string, payload: Record<string, Json>) => {
    await requestPayroll(id, operation, payload);
    await cache.invalidateQueries({ queryKey: scope });
  };

  const submitPartial = async (payload: Record<string, Json>) => {
    const results = await requestPartialSalaryImport(id, payload);
    void cache.invalidateQueries({ queryKey: scope });
    return results;
  };

  const createImportEmployee = async ({
    name,
    code,
    type,
    designation,
    staffType,
  }: NewImportEmployee) => {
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
        staff_type: staffType.trim() || null,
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

  async function exportMonthlyAttendance() {
    if (busy || !site) return;
    setBusy(true);
    setMessage("");
    try {
      const all = matchingWorkers;
      const people = new Map(
        (await loadMonthlyAttendance(site, month, now)).map((person) => [person.id, person]),
      );
      const names = new Map(teams.data?.map(({ id, name }) => [id, name]));
      await downloadReportWorkbook(
        `SIMEX_Attendance_${site.code}_${month}.xlsx`,
        attendanceWorkbook(
          site,
          month,
          now.date,
          all.map((worker) => ({
            code: worker.employee_code,
            name: worker.full_name,
            designation: worker.designation,
            team: (worker.team_id && names.get(worker.team_id)) || "",
            staffType: people.get(worker.id)?.staffType ?? null,
            days: people.get(worker.id)?.days ?? [],
          })),
        ),
      );
    } catch (error) {
      setMessage(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }

  async function fetchSalaryExport() {
    const rows: SalaryRecord[] = [];
    let after: string | undefined;
    for (;;) {
      const { data, error } = await withPayroll(supabase).rpc("monthly_salary_workbook", {
        p_site: id,
        p_month: period,
        ...(after ? { p_after: after } : {}),
      });
      if (error) throw error;
      const batch = data as unknown as (SalaryRecord & { id: string })[];
      rows.push(...batch);
      if (batch.length < 100) break;
      const next = batch.at(-1)?.id;
      if (!next || next === after) throw new Error("Salary export pagination did not advance.");
      after = next;
    }
    const included = new Set(matchingWorkers.map((worker) => worker.id));
    return rows.filter((row) => row.employee_id && included.has(row.employee_id));
  }

  async function exportMonthlySalary(combined = false) {
    if (busy || !permissions.includes("reports") || !permissions.includes("export") || !site)
      return;
    setBusy(true);
    setMessage("");
    try {
      if (combined) {
        const [salary, attendance] = await Promise.all([
          fetchSalaryExport(),
          loadMonthlyAttendance(site, month, now),
        ]);
        await downloadReportWorkbook(
          `SIMEX_Combined_${site.code}_${month}.xlsx`,
          combinedWorkbook(site, month, now.date, matchingWorkers, attendance, salary),
        );
        return;
      }
      const rows = await fetchSalaryExport();
      if (!rows.length) {
        setMessage("No salary records to export for this location and month.");
        return;
      }
      await downloadReportWorkbook(
        `SIMEX_Salary_${site.code}_${month}.xlsx`,
        salaryWorkbook(site, month, now.date, rows),
      );
    } catch (error) {
      setMessage(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }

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
        const header = table.createTHead().insertRow();
        for (const label of rows[0] ?? []) {
          const cell = document.createElement("th");
          cell.textContent = label.replace(/ minutes$/i, "");
          header.append(cell);
        }
        const body = table.createTBody();
        for (const row of rows.slice(1)) {
          const line = body.insertRow();
          row.forEach((value, index) => {
            line.insertCell().textContent =
              value && reportDuration(rows[0]?.[index] ?? "")
                ? formatDuration(Number(value))
                : value;
          });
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
        await downloadReportWorkbook(`simex-payroll-${kind}-${month}.xlsx`, {
          title: REPORT_NAMES[kind],
          context: `${site?.name ?? "SIMEX"} · ${month}`,
          headers: table.columns,
          rows: table.rows,
          sheet: "SIMEX Payroll",
          ...(table.rows.length ? { totals: reportTotals(table.columns, table.rows) } : {}),
        });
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
    { value: "employees", text: "Employee Salaries", show: true },
    { value: "payroll", text: "Monthly Salary", show: true },
    { value: "reports", text: "Reports", show: hasReports },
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
    <section className="page-flow">
      <PageTitle
        title="Salary & Payroll"
        description="Manage employee salaries, run payroll and record payments."
      >
        {(permissions.includes("policies") || access.data?.developer) && (
          <Button type="button" variant="outline" size="sm" onClick={() => openSection("settings")}>
            <Settings2 aria-hidden="true" /> Salary settings
          </Button>
        )}
      </PageTitle>
      <div
        className="grid grid-cols-2 gap-1.5 rounded-xl border bg-card p-1.5 sm:grid-cols-4"
        role="navigation"
        aria-label="Payroll sections"
      >
        {visibleTabs
          .filter((item) => item.show)
          .map((item) => (
            <Button
              key={item.value}
              type="button"
              variant={tab === item.value ? "secondary" : "ghost"}
              aria-current={tab === item.value ? "page" : undefined}
              className="h-auto min-h-11 min-w-0 whitespace-normal px-2 text-center leading-tight aria-[current=page]:font-semibold aria-[current=page]:text-navy"
              onClick={() => openSection(item.value)}
            >
              {item.text}
            </Button>
          ))}
      </div>
      {message && <Notice>{message}</Notice>}
      {!showImport && tab !== "settings" && (
        <div className="flex flex-wrap items-end gap-2">
          <Button variant="outline" onClick={() => stepMonth(-1)}>
            Previous month
          </Button>
          <label className="grid max-w-xs gap-1 text-sm font-medium">
            Payroll month
            <input
              className={inputClass}
              type="month"
              value={month}
              onChange={(event) => changeMonth(event.target.value)}
            />
          </label>
          <Button variant="outline" onClick={() => stepMonth(1)}>
            Next month
          </Button>
        </div>
      )}
      {tab === "overview" && (
        <div className="space-y-5">
          <Alert
            error={
              overview.error ?? historicalTotals.error ?? directory.error ?? advancesThisMonth.error
            }
          />
          <section className="rounded-xl border bg-card p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">Payroll for selected month</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Open a total to see the matching records.
                </p>
              </div>
              <Button onClick={() => openRoster("payroll")}>
                Open monthly payroll <ArrowRight aria-hidden="true" />
              </Button>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-5">
              {(
                [
                  [
                    "Historical Salary",
                    historicalTotals.data && money(historicalTotals.data.net),
                    () => openRoster("payroll", "historical"),
                    historicalTotals.data
                      ? `${historicalTotals.data.employees} imported salaries`
                      : "Imported records",
                  ],
                  [
                    "Draft salaries",
                    overview.data && money(overview.data.estimated),
                    () => openRoster("payroll", "draft"),
                    "Calculated and awaiting approval",
                  ],
                  [
                    "Finalized",
                    overview.data && money(overview.data.payable),
                    () => openRoster("payroll", "approved"),
                    "Approved salaries",
                  ],
                  [
                    "Paid",
                    overview.data && money(overview.data.paid),
                    () =>
                      hasReports
                        ? (openSection("reports"), setReportKind("payments"), setReportOffset(0))
                        : openRoster("payroll", "approved"),
                    "Recorded payments",
                  ],
                  [
                    "Still due",
                    overview.data && money(overview.data.outstanding),
                    openPayments,
                    "Approved amount outstanding",
                  ],
                ] as const
              ).map(([label, value, action, hint]) => (
                <button
                  key={label}
                  type="button"
                  className="min-w-0 rounded-lg text-left"
                  onClick={action}
                >
                  <Stat label={label} value={value ?? "—"} hint={hint} interactive />
                </button>
              ))}
            </div>
          </section>
          <section className="grid gap-3 rounded-xl border bg-card p-4 sm:p-5">
            <div>
              <h2 className="font-semibold">What needs attention</h2>
              {attentionCount === 0 && (
                <p className="mt-1 text-sm text-muted-foreground">
                  No missing salaries or saved drafts this month.
                </p>
              )}
              {attentionCount === undefined && !directory.isError && !overview.isError && (
                <p role="status" className="mt-1 text-sm text-muted-foreground">
                  Checking the monthly roster…
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {!!missingCount && (
                <Button variant="outline" onClick={() => openRoster("employees", "missing")}>
                  Set up salaries for {missingCount} employees
                </Button>
              )}
              {!!overview.data?.drafts && (
                <Button variant="outline" onClick={() => openRoster("payroll", "draft")}>
                  Review {overview.data.drafts} salary drafts
                </Button>
              )}
              {permissions.includes("import") && (
                <Button variant="outline" onClick={openImport}>
                  Import salaries
                </Button>
              )}
              {hasReports && (
                <Button
                  variant="outline"
                  onClick={() => {
                    openSection("reports");
                    setReportKind("advances");
                    setReportOffset(0);
                  }}
                >
                  Salary advances
                  {advancesThisMonth.data ? ` · ${money(advancesThisMonth.data.issued)}` : ""}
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
        <div className="grid gap-3">
          <dl
            aria-label="Salary totals for selected month"
            className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-lg border bg-card px-3 py-2 sm:grid-cols-4"
          >
            {[
              ["Employees", overview.data?.workers ?? "—"],
              ["Gross earnings", money(registerTotals.data?.gross)],
              ["Total deductions", money(registerTotals.data?.deductions)],
              ["Net payable", money(registerTotals.data?.net)],
              ["Draft estimate", money(overview.data?.estimated)],
              ["Finalized", money(overview.data?.payable)],
              ["Paid", money(overview.data?.paid)],
              ["Outstanding", money(overview.data?.outstanding)],
            ].map(([title, value]) => (
              <div key={title} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{title}</dt>
                <dd className="break-words text-sm font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          <Alert error={registerTotals.error} />
          <details className="rounded-md border bg-card p-3">
            <summary className="cursor-pointer text-sm font-medium">
              Payroll steps and checks
            </summary>
            <div className="pt-2">
              <PayrollGuide
                employees={
                  rosterQuery.isSuccess
                    ? Boolean(worker || visibleWorkers?.length || directoryWorkers.length)
                    : undefined
                }
                filtered={Boolean(search || team || category || rosterFilter !== "all")}
                selected={!!employee && detail.isSuccess}
                configured={
                  activity?.structures.some((item) => item.effective_from.slice(0, 7) <= month) ??
                  false
                }
                attendance={
                  liveEstimate.data
                    ? liveEstimate.data.attendanceDays > 0
                    : payable
                      ? true
                      : undefined
                }
                policy={
                  liveEstimate.data
                    ? !liveEstimate.data.missingPolicy && !liveEstimate.data.unconfirmedPolicy
                    : showPolicyStatus
                }
                calculated={Boolean(current && current.status !== "historical")}
                approved={!!payable}
                historical={current?.status === "historical"}
                issues={current?.calculation.issues?.length ?? liveEstimate.data?.issueCount ?? 0}
                open={(section) => openSection(section)}
                hasReports={hasReports}
              />
            </div>
          </details>
        </div>
      )}
      {showsRoster && (
        <>
          <div className="workspace-card grid min-w-0 gap-4">
            <h2 className="font-semibold">
              {tab === "employees" ? "Salary structure register" : "Monthly salary register"}
            </h2>
            <label className="grid max-w-lg gap-1 text-sm">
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
                Overtime eligibility
                <select
                  className={inputClass}
                  value={eligibilityFilter}
                  disabled={!eligibility.isSuccess}
                  onChange={(event) => {
                    setEligibilityFilter(event.target.value);
                    setPage(0);
                  }}
                >
                  <option value="all">All employees</option>
                  <option value="review">Needs configuration</option>
                  <option value="yes">Yes · hourly salary</option>
                  <option value="no">No · fixed monthly salary</option>
                </select>
              </label>
              {tab === "employees" && permissions.includes("structures") && (
                <EligibilityEditor
                  key={id}
                  site={id}
                  today={now.date}
                  employees={matchingWorkers}
                  bulk
                />
              )}
            </div>
            <Alert error={eligibility.error} />
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-[repeat(3,minmax(0,1fr))_auto] xl:items-end">
              <label className="grid min-w-0 gap-1 text-sm">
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
                  {tab === "employees" && <option value="configured">Configured salaries</option>}
                  <option value="uncalculated">Ready to calculate</option>
                  <option value="draft">Draft · needs review</option>
                  <option value="historical">Imported historical salaries</option>
                  <option value="approved">All approved salaries</option>
                  <option value="unpaid">Unpaid or partly paid</option>
                  <option value="paid">Paid</option>
                </select>
              </label>
              {tab === "payroll" && (
                <div className="flex flex-wrap gap-2 sm:col-span-full">
                  <Button
                    variant="outline"
                    disabled={busy || !directory.isSuccess || !matchingWorkers.length}
                    onClick={() => void exportMonthlyAttendance()}
                  >
                    Download Attendance Excel
                  </Button>
                  {permissions.includes("reports") && permissions.includes("export") && (
                    <>
                      <Button
                        variant="outline"
                        disabled={busy || !directory.isSuccess || !matchingWorkers.length}
                        onClick={() => void exportMonthlySalary()}
                      >
                        Download Salary Excel
                      </Button>
                      <Button
                        variant="outline"
                        disabled={busy || !directory.isSuccess || !matchingWorkers.length}
                        onClick={() => void exportMonthlySalary(true)}
                      >
                        Download Combined Excel
                      </Button>
                    </>
                  )}
                </div>
              )}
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
          </div>
          <div className="grid min-w-0 gap-3">
            <div className="min-w-0 space-y-2">
              <Alert error={rosterQuery.error} />
              {rosterQuery.isPending && <p role="status">Loading employees…</p>}
              {rosterQuery.isSuccess && !visibleWorkers?.length && (
                <Empty title="No employees match">
                  <p>Try another status, team, category or search term.</p>
                </Empty>
              )}
              {!!visibleWorkers?.length && (
                <SalaryRegister
                  key={tab}
                  workers={visibleWorkers}
                  teamNames={new Map(teams.data?.map(({ id, name }) => [id, name]))}
                  location={site?.name ?? ""}
                  structures={tab === "employees"}
                  {...(eligibility.data ? { eligibility: eligibility.data } : {})}
                  {...(tab === "payroll" && site
                    ? { monthly: { site, month, allWorkers: matchingWorkers } }
                    : {})}
                  onEmployee={(id) => {
                    setEmployee(id);
                    setConfirming(false);
                  }}
                />
              )}
              {(page > 0 || (visibleWorkers?.length ?? 0) >= 100) && (
                <div className="flex gap-2">
                  <Button variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>
                    Previous
                  </Button>
                  <Button
                    variant="outline"
                    disabled={
                      !fullRoster
                        ? (visibleWorkers?.length ?? 0) < 100
                        : (page + 1) * 100 >= matchingWorkers.length
                    }
                    onClick={() => setPage(page + 1)}
                  >
                    Next
                  </Button>
                </div>
              )}
            </div>
            {employee && (
              <Sheet
                open
                onOpenChange={(open) => {
                  if (!open && !busy) {
                    setEmployee(null);
                    setConfirming(false);
                  }
                }}
              >
                <SheetContent className="h-dvh max-h-dvh w-full sm:w-3/4 sm:max-w-3xl">
                  <SheetTitle>
                    {tab === "employees" ? "Salary structure" : "Salary breakdown"}
                  </SheetTitle>
                  <SheetDescription>
                    {site?.name} · {month}
                  </SheetDescription>
                  <section
                    key={`${employee}/${period}`}
                    aria-label="Employee payroll"
                    ref={employeeDetail}
                    tabIndex={-1}
                    className="scroll-mt-20 workspace-card space-y-4"
                  >
                    <h2 className="text-lg font-semibold">
                      {worker?.full_name ?? "Employee payroll"}
                    </h2>
                    <Alert error={detail.error} />
                    {detail.isPending && <p role="status">Loading employee salary information…</p>}
                    <Alert error={liveEstimate.error} />
                    {liveEstimate.data && liveEstimate.data.attendanceDays > 0 && (
                      <p className="rounded-md border p-2 text-sm">
                        {current?.status === "historical"
                          ? "Unposted comparison draft"
                          : "Attendance estimate"}{" "}
                        · {money(liveEstimate.data.net)}
                        {current?.status === "historical" &&
                          ` · Difference ${money((BigInt(liveEstimate.data.net) - BigInt(current.net)).toString())}`}
                        {liveEstimate.data.issueCount
                          ? ` · ${liveEstimate.data.issueCount} items to review`
                          : ""}
                      </p>
                    )}
                    {liveEstimate.data &&
                      (!liveEstimate.data.attendanceDays ||
                        liveEstimate.data.missingPolicy ||
                        liveEstimate.data.unconfirmedPolicy) && (
                        <div className="grid gap-2 rounded-lg border p-3 text-sm">
                          {!liveEstimate.data.attendanceDays && (
                            <p>
                              Attendance is missing for this month. The estimate may be incomplete.
                            </p>
                          )}
                          {liveEstimate.data.missingPolicy && (
                            <p>A payroll policy is missing for one or more dates.</p>
                          )}
                          {liveEstimate.data.unconfirmedPolicy && (
                            <p>A payroll policy needs confirmation.</p>
                          )}
                          <div className="flex flex-wrap gap-2">
                            <HistoricalAttendanceLink />
                            {permissions.includes("policies") && (
                              <Button variant="outline" onClick={() => openSection("settings")}>
                                Configure payroll
                              </Button>
                            )}
                          </div>
                        </div>
                      )}
                    {activity && (
                      <>
                        {tab === "payroll" &&
                          (current ? (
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
                                    {current.status === "historical" && BigInt(current.paid) === 0n
                                      ? "Not recorded"
                                      : money(current.paid)}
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
                              {current.calculation.fixedEarnings !== undefined && (
                                <PayrollFigures
                                  items={[
                                    [
                                      "Fixed salary portion",
                                      money(current.calculation.fixedEarnings),
                                    ],
                                    [
                                      "Hourly earnings before overtime",
                                      money(current.calculation.hourlyEarnings),
                                    ],
                                    [
                                      "Unauthorized absence deductions",
                                      money(current.calculation.unauthorizedDeductions),
                                    ],
                                  ]}
                                />
                              )}
                              {current.calculation.days && (
                                <SalaryPeriods days={current.calculation.days} />
                              )}
                              {draftOutdated && (
                                <Notice tone="warn">
                                  Attendance or salary inputs changed since this draft was saved.
                                  Recalculate the draft before finalizing.
                                </Notice>
                              )}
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
                                    Update the employee’s salary, attendance or payroll settings,
                                    then recalculate the draft.
                                  </p>
                                </aside>
                              ) : null}
                              {current.calculation.days?.length ? (
                                <DailyPayroll
                                  days={current.calculation.days}
                                  dateLabel={(date) =>
                                    worker && site?.department === "head_office" ? (
                                      <Link
                                        className="text-primary underline"
                                        to="/head-office"
                                        search={{ view: "daily", date, q: worker.employee_code }}
                                      >
                                        {date}
                                      </Link>
                                    ) : worker ? (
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
                            </>
                          ) : (
                            <p className="text-sm text-muted-foreground">
                              No payroll has been generated for this month.
                            </p>
                          ))}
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
                                  Approval locks the salary calculation. Check the amount and hours
                                  before confirming.
                                </p>
                                <div className="flex flex-wrap gap-2">
                                  <Button
                                    disabled={busy || draftOutdated}
                                    onClick={() => void calculate(true)}
                                  >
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
                        {tab === "employees" && (
                          <div className="grid gap-2 rounded-lg border p-3">
                            <Alert error={eligibilityHistory.error} />
                            {eligibilityHistory.data && (
                              <EligibilityHistory
                                versions={eligibilityHistory.data}
                                today={now.date}
                              />
                            )}
                            {permissions.includes("structures") && (
                              <div>
                                <EligibilityEditor
                                  key={employee}
                                  site={id}
                                  today={now.date}
                                  employees={[{ id: employee, full_name: "", employee_code: "" }]}
                                />
                              </div>
                            )}
                          </div>
                        )}
                        {tab === "payroll" && (
                          <FixedAbsenceReview
                            key={`${id}-${employee}-${period}`}
                            site={id}
                            employee={employee}
                            month={period}
                            canReview={permissions.includes("adjustments") && (!current || draft)}
                          />
                        )}
                        {tab === "employees" && permissions.includes("structures") && (
                          <StructureForm
                            key={employee}
                            employeeId={employee}
                            revision={activity.structures.find(
                              (item) => item.effective_from.slice(0, 7) <= month,
                            )}
                            submit={submit}
                            focused
                          />
                        )}
                        {tab === "payroll" &&
                          !current &&
                          !activity.structures.some(
                            (item) => item.effective_from.slice(0, 7) <= month,
                          ) && (
                            <div className="rounded-lg border p-3 text-sm">
                              <p>
                                No salary revision at this site applies to the selected month.
                                Review the employee’s salary setup; transferred employees may have a
                                revision at another site.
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
                                {salaryMethodName(revision.method)} ·{" "}
                                {money(revision.monthly_basic)}
                              </li>
                            ))}
                          </ul>
                        </details>
                        {tab === "payroll" &&
                          permissions.includes("adjustments") &&
                          (!current || draft) && (
                            <div className="flex flex-wrap gap-2">
                              {(["allowance", "deduction"] as const).map((kind) => (
                                <PayrollActionDialog
                                  key={kind}
                                  title={kind === "allowance" ? "Add allowance" : "Add deduction"}
                                  description={`${worker?.full_name ?? "Employee"} · ${month}`}
                                  submit={(data, requestId) =>
                                    submit("adjustment", {
                                      employeeId: employee,
                                      month: period,
                                      id: requestId,
                                      kind,
                                      amount: rupees(field(data, "amount")),
                                      reason: field(data, "reason"),
                                    })
                                  }
                                >
                                  <Control label="Amount (BDT)" name="amount" inputMode="decimal" />
                                  <Control label="Reason" name="reason" />
                                </PayrollActionDialog>
                              ))}
                            </div>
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
                        {tab === "payroll" && permissions.includes("advances") && (
                          <>
                            <PayrollActionDialog
                              title="Record salary advance"
                              description="Enter the amount issued to this employee."
                              submit={(data, requestId) =>
                                submit("advance", {
                                  employeeId: employee,
                                  id: requestId,
                                  issuedOn: field(data, "date"),
                                  amount: rupees(field(data, "amount")),
                                  reason: field(data, "reason"),
                                })
                              }
                            >
                              <Control label="Issued on" name="date" type="date" />
                              <Control label="Advance (BDT)" name="amount" />
                              <Control label="Reason" name="reason" />
                            </PayrollActionDialog>
                            {activity.advances.length > 0 && (!current || draft) && (
                              <PayrollActionDialog
                                title="Schedule an advance repayment"
                                description="The repayment will be deducted when this month’s pay is finalized."
                                submit={(data, requestId) =>
                                  submit("repayment", {
                                    employeeId: employee,
                                    id: requestId,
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
                              </PayrollActionDialog>
                            )}
                          </>
                        )}
                        {activity.advances.length > 0 && (
                          <details className="rounded border p-2">
                            <summary className="cursor-pointer">Advances and repayments</summary>
                            <ul className="text-sm">
                              {activity.advances.map((item) => (
                                <li key={item.id}>
                                  {item.issued_on} · {money(item.amount)} issued ·{" "}
                                  {money(item.balance)} outstanding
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
                        {tab === "payroll" &&
                          permissions.includes("payments") &&
                          payable &&
                          unpaid !== "0" && (
                            <PayrollActionDialog
                              key={employee}
                              title="Mark remaining salary as paid"
                              description="Confirm the payment for the full outstanding salary."
                              startOpen={paymentShortcut}
                              button="Mark as paid"
                              submit={(data, requestId) =>
                                submit("payment", {
                                  liabilityId: current.id,
                                  id: requestId,
                                  amount: unpaid,
                                  paidOn: field(data, "date"),
                                  method: field(data, "method"),
                                  reference: field(data, "ref"),
                                  notes: field(data, "notes"),
                                })
                              }
                            >
                              <p className="text-sm">Outstanding amount {money(unpaid)}</p>
                              <Control label="Payment date" name="date" type="date" />
                              <Control
                                label="Payment method"
                                name="method"
                                options={["cash", "bank", "mobile", "other"]}
                              />
                              <Control label="Payment reference" name="ref" />
                              <Control label="Notes" name="notes" required={false} />
                            </PayrollActionDialog>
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
                          </details>
                        )}
                      </>
                    )}
                  </section>
                </SheetContent>
              </Sheet>
            )}
          </div>
        </>
      )}
      {tab === "settings" && (
        <>
          <Alert
            error={
              policies.error
                ? new Error("Could not load payroll policies. Reload this page to try again.")
                : staff.error
            }
          />
          <PayrollPolicies
            key={id}
            policies={policies.data ?? []}
            loading={policies.isPending}
            failed={policies.isError}
            canEdit={permissions.includes("policies")}
            canApprove={permissions.includes("approve")}
            submit={submit}
          />
          {access.data?.developer && staff.data && <GrantForm staff={staff.data} submit={submit} />}
        </>
      )}
      {tab === "employees" && permissions.includes("import") && (
        <div>
          <HistoricalAttendanceLink />
        </div>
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
              submitPartial={submitPartial}
            />
          )}
        </>
      )}
      {tab === "reports" && permissions.includes("reports") && (
        <>
          {permissions.includes("export") && (
            <Button
              className="w-fit"
              variant="outline"
              disabled={busy}
              onClick={() => void exportMonthlySalary()}
            >
              Download Salary Excel
            </Button>
          )}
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

function PayrollGuide({
  employees,
  filtered,
  selected,
  configured,
  attendance,
  policy,
  calculated,
  approved,
  historical,
  issues,
  open,
  hasReports,
}: {
  employees: boolean | undefined;
  filtered: boolean;
  selected: boolean;
  configured: boolean;
  attendance: boolean | undefined;
  policy: boolean | undefined;
  calculated: boolean;
  approved: boolean;
  historical: boolean;
  issues: number;
  open: (section: PayrollSection) => void;
  hasReports: boolean;
}) {
  const { department } = useSiteOffice();
  const rows = [
    [
      "Employees added",
      employees ? "Ready" : employees === false && !filtered ? "Add employees" : "Check roster",
      employees || filtered ? null : department === "head_office" ? (
        <Link to="/head-office" search={{ view: "employees" }}>
          Add employees
        </Link>
      ) : (
        <Link to="/site-office/employees">Add employees</Link>
      ),
    ],
    [
      "Salary information",
      !selected ? "Select an employee" : configured ? "Ready" : "Missing",
      <button type="button" onClick={() => open("employees")}>
        Employee salaries
      </button>,
    ],
    [
      "Attendance available",
      attendance === true ? "Ready" : attendance === false ? "Missing" : "Review attendance",
      <PayrollAttendanceLink>Open daily attendance</PayrollAttendanceLink>,
    ],
    [
      "Salary policy confirmed",
      policy === true ? "Ready" : policy === false ? "Needs confirmation" : "Check settings",
      <button type="button" onClick={() => open("settings")}>
        Salary settings
      </button>,
    ],
    [
      "Salaries calculated",
      !selected
        ? "Select an employee"
        : historical
          ? "Historical import"
          : calculated
            ? "Draft saved"
            : "Calculate a draft",
      null,
    ],
    [
      "Reviewed and finalized",
      approved ? "Finalized" : issues ? `${issues} items to review` : "Awaiting review",
      hasReports ? (
        <button type="button" onClick={() => open("reports")}>
          Salary sheets
        </button>
      ) : null,
    ],
  ] as const;
  const ready = (value: string) => ["Ready", "Draft saved", "Finalized"].includes(value);
  return (
    <section className="workspace-card" aria-label="Monthly payroll guide">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <CalendarDays className="size-4 text-muted-foreground" aria-hidden="true" /> Monthly payroll
        checklist
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {selected
          ? historical
            ? "Imported for reference. Payment history is shown separately."
            : issues
              ? "Resolve the flagged items in the employee’s salary before finalizing."
              : "Review the selected employee’s salary and working hours below."
          : "Choose an employee below to check their salary, attendance and progress."}
      </p>
      <ol className="mt-3 grid min-w-0 gap-x-5 sm:grid-cols-2">
        {rows.map(([label, state, action], index) => (
          <li key={label} className="flex min-w-0 items-start gap-2 border-t py-2.5 text-sm">
            <span
              className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-xs font-semibold"
              aria-hidden="true"
            >
              {index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-medium">{label}</p>
              <div className="mt-0.5 flex flex-wrap gap-x-2.5 gap-y-1 text-xs">
                <span
                  className={ready(state) ? "font-semibold text-success" : "text-muted-foreground"}
                >
                  {state}
                </span>
                {action && (
                  <span className="font-medium text-navy [&_a]:underline [&_a]:underline-offset-2 [&_button]:underline [&_button]:underline-offset-2">
                    {action}
                  </span>
                )}
              </div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function PayrollAttendanceLink({ children }: { children: string }) {
  const { department } = useSiteOffice();
  return department === "head_office" ? (
    <Link
      className="text-sm font-medium hover:underline"
      to="/head-office"
      search={{ view: "daily" }}
    >
      {children}
    </Link>
  ) : (
    <Link className="text-sm font-medium hover:underline" to="/site-office/day">
      {children}
    </Link>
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
                  <div key={columns[index + 2]?.replace(/ minutes$/i, "")} className="min-w-0">
                    <dt className="text-xs text-muted-foreground">
                      {columns[index + 2]?.replace(/ minutes$/i, "")}
                    </dt>
                    <dd className="break-words">
                      {value && reportDuration(columns[index + 2] ?? "")
                        ? formatDuration(Number(value))
                        : value || "—"}
                    </dd>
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
                  {column.replace(/ minutes$/i, "")}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index} className="border-t">
                {row.map((cell, column) => (
                  <td key={column} className="p-3">
                    {cell && reportDuration(columns[column] ?? "")
                      ? formatDuration(Number(cell))
                      : cell}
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
