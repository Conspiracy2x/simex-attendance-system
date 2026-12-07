import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Download, FileUp, Plus, Printer, QrCode, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { useSiteOffice } from "@/components/site-office/context";
import { Empty, Field, PageTitle, Pill, WithSite, inputClass } from "@/components/site-office/ui";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import {
  STATUS_TEXT,
  datesBetween,
  dhakaNow,
  formatClock,
  formatDate,
  formatDuration,
} from "@/lib/attendance-rules";
import {
  EMPLOYMENT_TYPES,
  IMPORT_HEADERS,
  parseCsv,
  toCsv,
  validateImport,
  type ImportResult,
} from "@/lib/employee-import";
import { printQrCards, qrPng } from "@/lib/qr-print";
import {
  downloadBlob,
  fetchCalendar,
  fetchDays,
  fetchEmployees,
  fetchTeams,
  friendlyError,
  indexDays,
  soKeys,
  summarize,
  unwrap,
  type Employee,
  type Site,
  type Team,
} from "@/lib/site-office";

export const Route = createFileRoute("/_authenticated/site-office/employees")({
  head: () => ({
    meta: [
      { title: "Employees — SIMEX Attendance System" },
      { name: "description", content: "Manage SIMEX site workers, profiles and transfers." },
      { property: "og:title", content: "Employees — SIMEX Attendance System" },
      { property: "og:description", content: "Manage SIMEX site workers, profiles and transfers." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: () => <WithSite>{(site) => <EmployeesView key={site.id} site={site} />}</WithSite>,
});

const TYPE_TEXT: Record<string, string> = {
  permanent: "Permanent",
  contract: "Contract",
  daily: "Daily",
  temporary: "Temporary",
};
const PAGE = 50;

function EmployeesView({ site }: { site: Site }) {
  const employees = useQuery({
    queryKey: soKeys.employees(site.id),
    queryFn: () => fetchEmployees(site.id),
  });
  const teams = useQuery({ queryKey: soKeys.teams(site.id), queryFn: () => fetchTeams(site.id) });
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("active");
  const [teamFilter, setTeamFilter] = useState("all");
  const [shown, setShown] = useState(PAGE);
  const [editing, setEditing] = useState<Employee | "new" | null>(null);
  const [profile, setProfile] = useState<Employee | null>(null);
  const [importing, setImporting] = useState(false);
  const teamName = useMemo(
    () => new Map((teams.data ?? []).map((t) => [t.id, t.name])),
    [teams.data],
  );
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (employees.data ?? []).filter(
      (e) =>
        (status === "all" || e.status === status) &&
        (teamFilter === "all" ||
          (teamFilter === "none" ? e.team_id === null : e.team_id === teamFilter)) &&
        (q === "" ||
          e.full_name.toLowerCase().includes(q) ||
          e.employee_code.toLowerCase().includes(q) ||
          e.designation.toLowerCase().includes(q) ||
          e.mobile_number.includes(q)),
    );
  }, [employees.data, search, status, teamFilter]);

  if (employees.isPending || teams.isPending) return <PanelLoading />;
  if (employees.isError || teams.isError)
    return <PanelError onRetry={() => void Promise.all([employees.refetch(), teams.refetch()])} />;
  return (
    <div>
      <PageTitle
        title="Employees"
        description={`${employees.data.filter((e) => e.status === "active").length} active workers at ${site.name}. Workers do not need their own accounts.`}
      >
        <Button
          type="button"
          variant="outline"
          className="h-11"
          disabled={rows.length === 0}
          title="Print a QR card for every worker in the list below"
          onClick={() =>
            void printQrCards(
              rows.map((e) => ({ name: e.full_name, code: e.employee_code, token: e.qr_token })),
              `${site.name} — worker QR codes`,
            ).catch(() => toast.error("The QR codes could not be prepared for printing."))
          }
        >
          <QrCode className="size-4" aria-hidden="true" /> Print QR codes
        </Button>
        <Button type="button" variant="outline" className="h-11" onClick={() => setImporting(true)}>
          <FileUp className="size-4" aria-hidden="true" /> Import
        </Button>
        <Button type="button" className="h-11" onClick={() => setEditing("new")}>
          <Plus className="size-4" aria-hidden="true" /> Add employee
        </Button>
      </PageTitle>
      {employees.data.length === 0 ? (
        <Empty title="No employees at this site yet">
          <p>Add workers one at a time, or import your existing list from Excel or CSV.</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button type="button" className="h-11" onClick={() => setEditing("new")}>
              Add employee
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-11"
              onClick={() => setImporting(true)}
            >
              Import from Excel
            </Button>
          </div>
        </Empty>
      ) : (
        <>
          <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
            <div className="relative col-span-2 sm:col-span-1">
              <Search
                className="pointer-events-none absolute left-3 top-3.5 size-4 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                aria-label="Search employees"
                placeholder="Search name, ID, designation or mobile"
                className="h-11 bg-card pl-9"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setShown(PAGE);
                }}
              />
            </div>
            <select
              aria-label="Status"
              className={`${inputClass} bg-card sm:w-36`}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="all">All statuses</option>
            </select>
            <select
              aria-label="Team"
              className={`${inputClass} bg-card sm:w-44`}
              value={teamFilter}
              onChange={(e) => setTeamFilter(e.target.value)}
            >
              <option value="all">All teams</option>
              <option value="none">No team</option>
              {teams.data.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <p className="mb-2 text-xs text-muted-foreground">{rows.length} shown</p>
          <ul className="grid gap-2">
            {rows.slice(0, shown).map((e) => (
              <li
                key={e.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg border bg-card p-3"
              >
                <button type="button" className="min-w-0 text-left" onClick={() => setProfile(e)}>
                  <p className="truncate font-medium text-foreground">{e.full_name}</p>
                  <p className="truncate text-sm text-muted-foreground">
                    {e.employee_code}
                    {e.designation ? ` · ${e.designation}` : ""} ·{" "}
                    {e.team_id ? (teamName.get(e.team_id) ?? "Team") : "No team"}
                  </p>
                </button>
                <div className="flex items-center gap-2">
                  {e.status === "inactive" ? <Pill>Inactive</Pill> : null}
                  <Button
                    type="button"
                    variant="outline"
                    className="h-10"
                    onClick={() => setEditing(e)}
                  >
                    Edit
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          {rows.length > shown ? (
            <Button
              type="button"
              variant="outline"
              className="mt-3 h-11 w-full"
              onClick={() => setShown((n) => n + PAGE)}
            >
              Show more
            </Button>
          ) : null}
        </>
      )}
      {editing ? (
        <EmployeeDialog
          key={editing === "new" ? "new" : editing.id}
          employee={editing === "new" ? null : editing}
          site={site}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {profile ? (
        <ProfileDialog
          employee={profile}
          site={site}
          teamName={profile.team_id ? (teamName.get(profile.team_id) ?? null) : null}
          onClose={() => setProfile(null)}
        />
      ) : null}
      {importing ? (
        <ImportDialog
          site={site}
          teams={teams.data}
          existing={employees.data}
          onClose={() => setImporting(false)}
        />
      ) : null}
    </div>
  );
}

function EmployeeDialog({
  employee,
  site,
  onClose,
}: {
  employee: Employee | null;
  site: Site;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { sites } = useSiteOffice();
  const [form, setForm] = useState({
    employee_code: employee?.employee_code ?? "",
    full_name: employee?.full_name ?? "",
    designation: employee?.designation ?? "",
    department: employee?.department ?? "",
    employment_type: employee?.employment_type ?? "daily",
    mobile_number: employee?.mobile_number ?? "",
    joining_date: employee?.joining_date ?? "",
    site_id: employee?.site_id ?? site.id,
    team_id: employee?.team_id ?? "",
    status: employee?.status ?? "active",
  });
  const teams = useQuery({
    queryKey: soKeys.teams(form.site_id),
    queryFn: () => fetchTeams(form.site_id),
  });
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form, value: string) =>
    setForm((f) => ({ ...f, [key]: value, ...(key === "site_id" ? { team_id: "" } : {}) }));
  const save = async () => {
    if (!form.employee_code.trim() || !form.full_name.trim())
      return void toast.error("Enter the employee ID and name.");
    const values = {
      ...form,
      employee_code: form.employee_code.trim(),
      full_name: form.full_name.trim(),
      joining_date: form.joining_date || null,
      team_id: form.team_id || null,
    };
    setBusy(true);
    const { error } = employee
      ? await supabase.from("employees").update(values).eq("id", employee.id)
      : await supabase.from("employees").insert(values);
    setBusy(false);
    if (error)
      return void toast.error("The employee was not saved.", { description: friendlyError(error) });
    toast.success(employee ? "Employee updated." : "Employee added.");
    await queryClient.invalidateQueries({ queryKey: soKeys.all });
    onClose();
  };
  const text = (
    key: "employee_code" | "full_name" | "designation" | "department" | "mobile_number",
    label: string,
    max: number,
  ) => (
    <Field label={label} htmlFor={`emp-${key}`}>
      <Input
        id={`emp-${key}`}
        className="h-11"
        maxLength={max}
        value={form[key]}
        onChange={(e) => set(key, e.target.value)}
      />
    </Field>
  );
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{employee ? `Edit ${employee.full_name}` : "Add employee"}</DialogTitle>
          <DialogDescription>
            Past attendance is kept when a worker is transferred, edited or made inactive.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          {text("employee_code", "Employee ID", 30)}
          {text("full_name", "Name", 120)}
          {text("designation", "Designation", 80)}
          {text("department", "Department", 80)}
          <Field label="Employment type" htmlFor="emp-type">
            <select
              id="emp-type"
              className={inputClass}
              value={form.employment_type}
              onChange={(e) => set("employment_type", e.target.value)}
            >
              {EMPLOYMENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TYPE_TEXT[t]}
                </option>
              ))}
            </select>
          </Field>
          {text("mobile_number", "Mobile number", 30)}
          <Field label="Joining date" htmlFor="emp-joined">
            <input
              id="emp-joined"
              type="date"
              className={inputClass}
              value={form.joining_date}
              onChange={(e) => set("joining_date", e.target.value)}
            />
          </Field>
          <Field label="Employment status" htmlFor="emp-status">
            <select
              id="emp-status"
              className={inputClass}
              value={form.status}
              onChange={(e) => set("status", e.target.value)}
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </Field>
          <Field
            label="Assigned site"
            htmlFor="emp-site"
            hint="Changing the site transfers the worker and is recorded."
          >
            <select
              id="emp-site"
              className={inputClass}
              value={form.site_id}
              onChange={(e) => set("site_id", e.target.value)}
            >
              {sites
                .filter((s) => s.status !== "archived" || s.id === form.site_id)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Assigned team" htmlFor="emp-team">
            <select
              id="emp-team"
              className={inputClass}
              value={form.team_id}
              onChange={(e) => set("team_id", e.target.value)}
            >
              <option value="">No team</option>
              {(teams.data ?? [])
                .filter((t) => t.status === "active" || t.id === form.team_id)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
            </select>
          </Field>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button type="button" className="h-11" disabled={busy} onClick={() => void save()}>
            {busy ? "Saving…" : "Save employee"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ProfileDialog({
  employee,
  site,
  teamName,
  onClose,
}: {
  employee: Employee;
  site: Site;
  teamName: string | null;
  onClose: () => void;
}) {
  const { now, sites } = useSiteOffice();
  const from = new Date(Date.parse(`${now.date}T00:00:00Z`) - 29 * 86400000)
    .toISOString()
    .slice(0, 10);
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void qrPng(employee.qr_token)
      .then((url) => (live ? setQr(url) : undefined))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [employee.qr_token]);
  const history = useQuery({
    queryKey: ["site-office", "employee-history", employee.id, from, now.date],
    queryFn: async () => {
      const [days, cal, transfers] = await Promise.all([
        fetchDays(from, now.date, site.id, employee.id),
        fetchCalendar(site.id, from, now.date),
        supabase
          .from("employee_transfers")
          .select("*")
          .eq("employee_id", employee.id)
          .order("moved_at", { ascending: false })
          .limit(20),
      ]);
      return { days: indexDays(days), cal, transfers: unwrap(transfers) };
    },
  });
  const siteName = (id: string | null) => sites.find((s) => s.id === id)?.name ?? "another site";
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{employee.full_name}</DialogTitle>
          <DialogDescription>
            {employee.employee_code} · {site.name} · {teamName ?? "No team"}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            {(
              [
                ["Designation", employee.designation],
                ["Department", employee.department],
                [
                  "Employment type",
                  TYPE_TEXT[employee.employment_type] ?? employee.employment_type,
                ],
                ["Mobile", employee.mobile_number],
                ["Joined", employee.joining_date ?? ""],
                ["Status", employee.status === "active" ? "Active" : "Inactive"],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{k}</dt>
                <dd className="truncate font-medium text-foreground">{v || "—"}</dd>
              </div>
            ))}
          </dl>
          <div className="justify-self-center text-center">
            {qr ? (
              <img
                src={qr}
                alt={`QR code for ${employee.full_name}`}
                className="size-36 rounded-md border"
              />
            ) : (
              <div className="size-36 rounded-md border bg-muted" />
            )}
            {qr ? (
              <div className="mt-2 flex flex-wrap justify-center gap-2">
                <Button asChild variant="outline" className="h-10">
                  <a href={qr} download={`${employee.employee_code}-qr.png`}>
                    <Download className="size-4" aria-hidden="true" /> Download
                  </a>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-10"
                  onClick={() =>
                    void printQrCards(
                      [
                        {
                          name: employee.full_name,
                          code: employee.employee_code,
                          token: employee.qr_token,
                        },
                      ],
                      `${employee.full_name} — QR code`,
                    ).catch(() => toast.error("The QR code could not be prepared for printing."))
                  }
                >
                  <Printer className="size-4" aria-hidden="true" /> Print
                </Button>
              </div>
            ) : null}
            <p className="mt-1 max-w-44 text-xs leading-5 text-muted-foreground">
              {employee.status === "active"
                ? "This code never changes and holds no personal details."
                : "This worker is inactive, so the code cannot record attendance."}
            </p>
          </div>
        </div>
        <h3 className="mt-2 text-sm font-semibold">Last 30 days</h3>
        {history.isPending ? (
          <PanelLoading />
        ) : history.isError ? (
          <PanelError onRetry={() => void history.refetch()} />
        ) : (
          <>
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full min-w-[560px] text-sm">
                <thead className="bg-muted text-left text-xs text-muted-foreground">
                  <tr>
                    {["Date", "In", "Out", "In", "Out", "Status", "Worked", "Overtime"].map(
                      (h, i) => (
                        <th key={i} className="px-3 py-2 font-medium">
                          {h}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {datesBetween(from, now.date)
                    .reverse()
                    .map((d) => {
                      const s = summarize(
                        employee.id,
                        site.id,
                        d,
                        history.data.days,
                        history.data.cal,
                        now,
                      );
                      return (
                        <tr key={d} className="border-t">
                          <td className="whitespace-nowrap px-3 py-2">{d}</td>
                          <td className="px-3 py-2 tabular-nums">{formatClock(s.events.mi)}</td>
                          <td className="px-3 py-2 tabular-nums">{formatClock(s.events.mo)}</td>
                          <td className="px-3 py-2 tabular-nums">{formatClock(s.events.ai)}</td>
                          <td className="px-3 py-2 tabular-nums">{formatClock(s.events.fo)}</td>
                          <td className="whitespace-nowrap px-3 py-2">
                            {STATUS_TEXT[s.status]}
                            {s.corrected ? " (corrected)" : ""}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                            {s.worked ? formatDuration(s.worked) : "—"}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                            {s.overtime ? formatDuration(s.overtime) : "—"}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
            <h3 className="mt-2 text-sm font-semibold">Transfers</h3>
            {history.data.transfers.length === 0 ? (
              <p className="text-sm text-muted-foreground">No transfers recorded.</p>
            ) : (
              <ul className="grid gap-1 text-sm text-muted-foreground">
                {history.data.transfers.map((t) => (
                  <li key={t.id}>
                    {formatDate(dhakaNow(new Date(t.moved_at)).date)} —{" "}
                    {t.from_site_id !== t.to_site_id
                      ? `moved from ${siteName(t.from_site_id)} to ${siteName(t.to_site_id)}`
                      : "changed team"}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

async function readTable(file: File): Promise<string[][]> {
  if (/\.csv$/i.test(file.name)) return parseCsv(await file.text());
  const { readSheet } = await import("read-excel-file/browser");
  const sheet = await readSheet(file);
  return sheet.map((row) =>
    row.map((c) =>
      c === null ? "" : c instanceof Date ? c.toISOString().slice(0, 10) : String(c),
    ),
  );
}
const TEMPLATE_ROWS: string[][] = [
  [...IMPORT_HEADERS],
  ["EMP-0001", "Example Worker", "Mason", "Civil", "daily", "01700000000", "2026-01-15", ""],
];

function ImportDialog({
  site,
  teams,
  existing,
  onClose,
}: {
  site: Site;
  teams: Team[];
  existing: Employee[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [result, setResult] = useState<ImportResult | null>(null);
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ added: number; failed: string[] } | null>(null);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    setDone(null);
    try {
      // Employee IDs are unique across all sites, so every existing ID is checked, not only this site's.
      const codes = new Set(existing.map((e) => e.employee_code.toLowerCase()));
      const table = await readTable(file);
      const firstPass = validateImport(table, codes, teams);
      const wanted = firstPass.rows.map((r) => r.employee_code);
      const taken = new Set<string>();
      for (let i = 0; i < wanted.length; i += 200)
        for (const row of unwrap(
          await supabase
            .from("employees")
            .select("employee_code")
            .in("employee_code", wanted.slice(i, i + 200)),
        ))
          taken.add(row.employee_code.toLowerCase());
      setResult(
        taken.size ? validateImport(table, new Set([...codes, ...taken]), teams) : firstPass,
      );
    } catch {
      setResult({
        rows: [],
        issues: [
          { line: 0, message: "This file could not be read. Use the Excel or CSV template." },
        ],
      });
    }
  };
  const template = async (kind: "csv" | "xlsx") => {
    if (kind === "csv")
      return downloadBlob(
        new Blob([toCsv(TEMPLATE_ROWS)], { type: "text/csv" }),
        "simex-employees-template.csv",
      );
    const { default: writeExcelFile } = await import("write-excel-file/browser");
    downloadBlob(await writeExcelFile(TEMPLATE_ROWS).toBlob(), "simex-employees-template.xlsx");
  };
  const confirm = async () => {
    if (!result) return;
    setBusy(true);
    let added = 0;
    const failed: string[] = [];
    for (let i = 0; i < result.rows.length; i += 200) {
      const chunk = result.rows.slice(i, i + 200);
      const { error } = await supabase
        .from("employees")
        .insert(chunk.map((r) => ({ ...r, site_id: site.id })));
      if (error)
        failed.push(
          `Rows ${chunk[0]?.employee_code} to ${chunk[chunk.length - 1]?.employee_code}: ${friendlyError(error)}`,
        );
      else added += chunk.length;
    }
    setBusy(false);
    setDone({ added, failed });
    await queryClient.invalidateQueries({ queryKey: soKeys.all });
  };
  const errorReport = () =>
    result &&
    downloadBlob(
      new Blob([toCsv([["Line", "Problem"], ...result.issues.map((i) => [i.line, i.message])])], {
        type: "text/csv",
      }),
      "simex-import-problems.csv",
    );

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import employees to {site.name}</DialogTitle>
          <DialogDescription>
            Use the template, fill one worker per row, then choose the file. Nothing is saved until
            you confirm.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="h-10"
            onClick={() => void template("xlsx")}
          >
            <Download className="size-4" aria-hidden="true" /> Excel template
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-10"
            onClick={() => void template("csv")}
          >
            <Download className="size-4" aria-hidden="true" /> CSV template
          </Button>
        </div>
        <Field
          label="Spreadsheet file"
          htmlFor="import-file"
          hint={fileName || "Excel (.xlsx) or CSV"}
        >
          <input
            id="import-file"
            type="file"
            accept=".xlsx,.csv"
            className="text-sm file:mr-3 file:h-11 file:rounded-md file:border file:bg-card file:px-4 file:text-sm file:font-medium"
            onChange={(e) => void choose(e.target.files?.[0])}
          />
        </Field>
        {done ? (
          <div role="status" className="rounded-md border bg-muted p-3 text-sm">
            <p className="font-medium text-foreground">{done.added} employees added.</p>
            {done.failed.map((f) => (
              <p key={f} className="text-destructive">
                {f}
              </p>
            ))}
          </div>
        ) : result ? (
          <div className="grid gap-3 text-sm">
            <p>
              <span className="font-medium text-success">{result.rows.length} ready to add</span> ·{" "}
              <span
                className={
                  result.issues.length ? "font-medium text-destructive" : "text-muted-foreground"
                }
              >
                {result.issues.length} with problems (will be skipped)
              </span>
            </p>
            {result.issues.length > 0 ? (
              <div className="max-h-40 overflow-y-auto rounded-md border p-2 text-xs">
                {result.issues.slice(0, 100).map((i) => (
                  <p key={`${i.line}-${i.message}`}>
                    {i.line > 0 ? `Line ${i.line}: ` : ""}
                    {i.message}
                  </p>
                ))}
              </div>
            ) : null}
            {result.issues.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                className="h-10 justify-self-start"
                onClick={errorReport}
              >
                Download problem list
              </Button>
            ) : null}
            {result.rows.length > 0 ? (
              <div className="max-h-48 overflow-auto rounded-md border">
                <table className="w-full min-w-[420px] text-xs">
                  <tbody>
                    {result.rows.slice(0, 50).map((r) => (
                      <tr key={r.employee_code} className="border-b last:border-0">
                        <td className="px-2 py-1.5 font-medium">{r.employee_code}</td>
                        <td className="px-2 py-1.5">{r.full_name}</td>
                        <td className="px-2 py-1.5">{r.designation}</td>
                        <td className="px-2 py-1.5">{TYPE_TEXT[r.employment_type]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {result.rows.length > 50 ? (
              <p className="text-xs text-muted-foreground">
                Showing the first 50 of {result.rows.length}.
              </p>
            ) : null}
          </div>
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            onClick={onClose}
            disabled={busy}
          >
            {done ? "Close" : "Cancel"}
          </Button>
          {!done ? (
            <Button
              type="button"
              className="h-11"
              disabled={busy || !result || result.rows.length === 0}
              onClick={() => void confirm()}
            >
              {busy ? "Adding…" : `Add ${result?.rows.length ?? 0} employees`}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
