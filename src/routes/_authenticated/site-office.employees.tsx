import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Download, FileUp, MoreHorizontal, Plus, Printer, QrCode, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { EmployeeActionDialog } from "@/components/site-office/employee-action-dialog";
import { EmployeeImportDialog } from "@/components/site-office/employee-import-dialog";
import { PayrollProfile } from "@/components/site-office/payroll-profile";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
  EMPLOYEE_STATUS_LABELS,
  type EmployeeAction,
  type EmployeeStatus,
} from "@/lib/employee-lifecycle";
import { EMPLOYMENT_TYPES } from "@/lib/employee-import";
import { usePayrollAccess } from "@/lib/payroll/api";
import { printQrCards, qrPng } from "@/lib/qr-print";
import {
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
type ConfirmAction = Exclude<EmployeeAction, "review_delete">;
type EmployeeEditor = { employee: Employee | null; mode: "add" | "edit" | "transfer" };

export function EmployeesView({ site }: { site: Site }) {
  const cache = useQueryClient();
  const { isAdmin } = useSiteOffice();
  const employees = useQuery({
    queryKey: soKeys.employees(site.id),
    queryFn: () => fetchEmployees(site.id),
  });
  const teams = useQuery({ queryKey: soKeys.teams(site.id), queryFn: () => fetchTeams(site.id) });
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("active");
  const [teamFilter, setTeamFilter] = useState("all");
  const [shown, setShown] = useState(PAGE);
  const [editing, setEditing] = useState<EmployeeEditor | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState<{
    action: ConfirmAction;
    people: Employee[];
  } | null>(null);
  const reviewAction = (action: ConfirmAction, people: Employee[]) =>
    setConfirming({ action, people });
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
          e.mobile_number.includes(q) ||
          (e.team_id ? teamName.get(e.team_id)?.toLowerCase().includes(q) : "no team".includes(q))),
    );
  }, [employees.data, search, status, teamFilter, teamName]);
  const selected = rows.filter((person) => selectedIds.has(person.id));
  const activeCount = employees.data?.filter((person) => person.status === "active").length ?? 0;
  const archivedCount =
    employees.data?.filter((person) => person.status === "archived").length ?? 0;
  const counts = {
    active: activeCount,
    archived: archivedCount,
    inactive: (employees.data?.length ?? 0) - activeCount - archivedCount,
  };
  const resetSelection = () => {
    setShown(PAGE);
    setSelectedIds(new Set());
  };

  if (employees.isPending || teams.isPending) return <PanelLoading />;
  if (employees.isError || teams.isError)
    return <PanelError onRetry={() => void Promise.all([employees.refetch(), teams.refetch()])} />;
  return (
    <div>
      <PageTitle
        title="Employees"
        description={`${site.name} · ${activeCount} active · ${counts.inactive} inactive · ${archivedCount} archived`}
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
        <Button
          type="button"
          className="h-11"
          onClick={() => setEditing({ employee: null, mode: "add" })}
        >
          <Plus className="size-4" aria-hidden="true" /> Add employee
        </Button>
      </PageTitle>
      {employees.data.length === 0 ? (
        <Empty title="No employees at this site yet">
          <p>Add workers one at a time, or import your existing list from Excel or CSV.</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              type="button"
              className="h-11"
              onClick={() => setEditing({ employee: null, mode: "add" })}
            >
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
                placeholder="Search name, ID, designation or team"
                className="h-11 bg-card pl-9"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  resetSelection();
                }}
              />
            </div>
            <select
              aria-label="Status"
              className={`${inputClass} bg-card sm:w-36`}
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                resetSelection();
              }}
            >
              <option value="all">All employees ({employees.data.length})</option>
              {(Object.keys(EMPLOYEE_STATUS_LABELS) as EmployeeStatus[]).map((key) => (
                <option key={key} value={key}>
                  {EMPLOYEE_STATUS_LABELS[key]} ({counts[key]})
                </option>
              ))}
            </select>
            <select
              aria-label="Team"
              className={`${inputClass} bg-card sm:w-44`}
              value={teamFilter}
              onChange={(e) => {
                setTeamFilter(e.target.value);
                resetSelection();
              }}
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
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
            {rows.length > 0 ? (
              <label className="flex min-h-10 items-center gap-2">
                <input
                  type="checkbox"
                  checked={selected.length === rows.length}
                  onChange={(event) =>
                    setSelectedIds(
                      new Set(event.target.checked ? rows.map((person) => person.id) : []),
                    )
                  }
                />
                Select all {rows.length} matching
              </label>
            ) : (
              <p className="text-muted-foreground">No employees match these filters.</p>
            )}
            {selected.length > 0 && (
              <p className="font-medium" aria-live="polite">
                {selected.length} selected
              </p>
            )}
          </div>
          {selected.length > 0 && (
            <div className="mb-3 flex flex-wrap gap-2 rounded-lg border bg-card p-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => reviewAction("activate", selected)}
                disabled={selected.every(
                  (person) =>
                    person.status === "active" || (!isAdmin && person.status === "archived"),
                )}
              >
                Activate selected
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => reviewAction("deactivate", selected)}
                disabled={selected.every((person) => person.status !== "active")}
              >
                Deactivate selected
              </Button>
              {isAdmin && (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => reviewAction("archive", selected)}
                    disabled={selected.every((person) => person.status === "archived")}
                  >
                    Archive selected
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="text-destructive"
                    onClick={() => reviewAction("delete", selected)}
                  >
                    Delete selected
                  </Button>
                </>
              )}
              <Button type="button" variant="ghost" onClick={() => setSelectedIds(new Set())}>
                Clear selection
              </Button>
            </div>
          )}
          <ul className="grid gap-2">
            {rows.slice(0, shown).map((e) => (
              <li
                key={e.id}
                className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-lg border bg-card p-2 sm:gap-3 sm:p-3"
              >
                <label className="flex min-h-11 w-7 items-center justify-center sm:w-9">
                  <input
                    type="checkbox"
                    aria-label={`Select ${e.full_name}`}
                    checked={selectedIds.has(e.id)}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setSelectedIds((before) => {
                        const next = new Set(before);
                        if (checked) next.add(e.id);
                        else next.delete(e.id);
                        return next;
                      });
                    }}
                  />
                </label>
                <button type="button" className="min-w-0 text-left" onClick={() => setProfile(e)}>
                  <p className="truncate font-medium text-foreground">{e.full_name}</p>
                  <p className="truncate text-sm text-muted-foreground">
                    {e.employee_code}
                    {e.designation ? ` · ${e.designation}` : ""} ·{" "}
                    {e.team_id ? (teamName.get(e.team_id) ?? "Team") : "No team"}
                  </p>
                  <Pill>{EMPLOYEE_STATUS_LABELS[e.status as EmployeeStatus] ?? e.status}</Pill>
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-11"
                      aria-label={`Actions for ${e.full_name}`}
                    >
                      <MoreHorizontal className="size-5" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {e.status !== "archived" && (
                      <>
                        <DropdownMenuItem
                          onSelect={() => setEditing({ employee: e, mode: "edit" })}
                        >
                          Edit employee
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => setEditing({ employee: e, mode: "transfer" })}
                        >
                          Transfer employee
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() =>
                            reviewAction(e.status === "active" ? "deactivate" : "activate", [e])
                          }
                        >
                          {e.status === "active" ? "Deactivate employee" : "Activate employee"}
                        </DropdownMenuItem>
                      </>
                    )}
                    {isAdmin && (
                      <>
                        {e.status !== "archived" && <DropdownMenuSeparator />}
                        <DropdownMenuItem
                          onSelect={() =>
                            reviewAction(e.status === "archived" ? "activate" : "archive", [e])
                          }
                        >
                          {e.status === "archived" ? "Restore employee" : "Archive employee"}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="text-destructive"
                          onSelect={() => reviewAction("delete", [e])}
                        >
                          Delete employee
                        </DropdownMenuItem>
                      </>
                    )}
                    {!isAdmin && e.status === "archived" && (
                      <DropdownMenuItem onSelect={() => setProfile(e)}>
                        View employee history
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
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
          key={`${editing.mode}:${editing.employee?.id ?? "new"}`}
          employee={editing.employee}
          mode={editing.mode}
          site={site}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {confirming && (
        <EmployeeActionDialog
          key={confirming.action}
          site={site.id}
          action={confirming.action}
          people={confirming.people}
          onClose={() => setConfirming(null)}
          onArchive={(people) => reviewAction("archive", people)}
          onChanged={async (results) => {
            setSelectedIds((before) => {
              const next = new Set(before);
              for (const row of results)
                if (row.outcome !== "blocked") next.delete(row.employee_id);
              return next;
            });
            await Promise.all([
              cache.invalidateQueries({ queryKey: soKeys.employees(site.id) }),
              cache.invalidateQueries({ queryKey: ["payroll"] }),
            ]);
          }}
        />
      )}
      {profile ? (
        <ProfileDialog
          employee={profile}
          site={site}
          teamName={profile.team_id ? (teamName.get(profile.team_id) ?? null) : null}
          onClose={() => setProfile(null)}
        />
      ) : null}
      {importing ? (
        <EmployeeImportDialog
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
  mode,
  site,
  onClose,
}: {
  employee: Employee | null;
  mode: EmployeeEditor["mode"];
  site: Site;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { transferSites: sites } = useSiteOffice();
  const transfer = mode === "transfer";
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
    if (transfer && form.site_id === employee?.site_id)
      return void toast.error("Choose a different site for the transfer.");
    setBusy(true);
    const result = employee
      ? await supabase
          .from("employees")
          .update(transfer ? { site_id: values.site_id, team_id: values.team_id } : values)
          .eq("id", employee.id)
          .eq("site_id", employee.site_id)
          .select("id")
          .maybeSingle()
      : await supabase.from("employees").insert(values).select("id").single();
    const { error } = result;
    setBusy(false);
    if (error)
      return void toast.error("The employee was not saved.", { description: friendlyError(error) });
    if (!result.data)
      return void toast.error("This employee moved or is no longer available. Refresh the list.");
    toast.success(
      transfer ? "Employee transferred." : employee ? "Employee updated." : "Employee added.",
    );
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: soKeys.all }),
      queryClient.invalidateQueries({ queryKey: ["payroll"] }),
    ]);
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
          <DialogTitle>
            {employee ? `${transfer ? "Transfer" : "Edit"} ${employee.full_name}` : "Add employee"}
          </DialogTitle>
          <DialogDescription>
            Past attendance is kept when a worker is transferred, edited or made inactive.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          {!transfer && (
            <>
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
            </>
          )}
          {(transfer || !employee) && (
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
          )}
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
            {busy ? "Saving…" : transfer ? "Transfer employee" : "Save employee"}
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
  const { now, transferSites: sites } = useSiteOffice();
  const payroll = usePayrollAccess();
  const [salaryTab, setSalaryTab] = useState(false);
  const canViewSalary = !payroll.isError && payroll.data?.capabilities.includes("view");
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
        {canViewSalary && (
          <div className="flex gap-2" role="group" aria-label="Employee profile sections">
            <Button
              variant={salaryTab ? "outline" : "default"}
              type="button"
              aria-pressed={!salaryTab}
              onClick={() => setSalaryTab(false)}
            >
              Attendance
            </Button>
            <Button
              variant={salaryTab ? "default" : "outline"}
              type="button"
              aria-pressed={salaryTab}
              onClick={() => setSalaryTab(true)}
            >
              Salary
            </Button>
          </div>
        )}
        {canViewSalary && salaryTab ? (
          <PayrollProfile employee={employee.id} site={site.id} />
        ) : (
          <>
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
                    [
                      "Status",
                      EMPLOYEE_STATUS_LABELS[employee.status as EmployeeStatus] ?? employee.status,
                    ],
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
                        ).catch(() =>
                          toast.error("The QR code could not be prepared for printing."),
                        )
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
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
