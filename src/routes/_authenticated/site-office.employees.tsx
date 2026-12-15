import { EmployeeWorkSettings } from "@/components/site-office/employee-work-settings";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Download, FileUp, MoreHorizontal, Plus, QrCode, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { EmployeeActionDialog } from "@/components/site-office/employee-action-dialog";
import { EmployeeImportDialog } from "@/components/site-office/employee-import-dialog";
import { EmployeeProfile } from "@/components/site-office/employee-profile";
import { PaymentAccessSettings, PaymentFields } from "@/components/site-office/employee-payment";
import {
  PROFILE_FIELDS,
  cleanProfile,
  profileIssue,
  cleanMobile,
  validMobile,
  cleanPayment,
  paymentIssue,
  type ProfileDetails,
  type PaymentDetails,
} from "@/lib/employee-fields";
import { importEmployeesWithPayment, useEmployeePaymentAccess } from "@/lib/employee-information";
import { downloadReportWorkbook } from "@/lib/report-workbook";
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
  EMPLOYEE_STATUS_LABELS,
  type EmployeeAction,
  type EmployeeStatus,
} from "@/lib/employee-lifecycle";
import { EMPLOYMENT_TYPES } from "@/lib/employee-import";
import { printQrCards } from "@/lib/qr-print";
import {
  fetchEmployees,
  fetchTeams,
  friendlyError,
  soKeys,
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
  const [bulkStaffType, setBulkStaffType] = useState("");
  const [classifying, setClassifying] = useState(false);
  const [staffFilter, setStaffFilter] = useState("all");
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
  const [workSettings, setWorkSettings] = useState<Employee[]>([]);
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
        (staffFilter === "all" ||
          (staffFilter === "none" ? !e.staff_type : e.staff_type === staffFilter)) &&
        (teamFilter === "all" ||
          (teamFilter === "none" ? e.team_id === null : e.team_id === teamFilter)) &&
        (q === "" ||
          e.full_name.toLowerCase().includes(q) ||
          e.employee_code.toLowerCase().includes(q) ||
          e.designation.toLowerCase().includes(q) ||
          (e.staff_type ?? "").toLowerCase().includes(q) ||
          e.mobile_number.includes(q) ||
          (e.team_id ? teamName.get(e.team_id)?.toLowerCase().includes(q) : "no team".includes(q))),
    );
  }, [employees.data, search, status, teamFilter, staffFilter, teamName]);
  const selected = rows.filter((person) => selectedIds.has(person.id));
  const staffTypes = [
    ...new Set(
      (employees.data ?? []).flatMap((person) => (person.staff_type ? [person.staff_type] : [])),
    ),
  ].sort();
  async function classifySelected() {
    if (!selected.length || classifying) return;
    const value = bulkStaffType.trim() || null;
    if (
      !window.confirm(
        value
          ? `Set Staff Type to ${value} for ${selected.length} employees?`
          : `Clear Staff Type for ${selected.length} employees?`,
      )
    )
      return;
    setClassifying(true);
    let updated = 0;
    try {
      for (let index = 0; index < selected.length; index += 100) {
        const ids = selected.slice(index, index + 100).map(({ id }) => id);
        const { data, error } = await supabase
          .from("employees")
          .update({ staff_type: value })
          .eq("site_id", site.id)
          .in("id", ids)
          .select("id");
        if (error) throw error;
        updated += data.length;
      }
      toast.success(`Staff Type updated for ${updated} of ${selected.length} selected employees.`);
    } catch (error) {
      toast.error(`Updated ${updated} employees before the request stopped.`, {
        description: friendlyError(error),
      });
    } finally {
      setClassifying(false);
      await employees.refetch();
    }
  }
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
          <FileUp className="size-4" aria-hidden="true" /> Import Excel
        </Button>
        <Button
          type="button"
          className="h-11"
          onClick={() => setEditing({ employee: null, mode: "add" })}
        >
          <Plus className="size-4" aria-hidden="true" /> Add employee
        </Button>
        <Button
          variant="outline"
          disabled={!rows.length}
          onClick={() =>
            void downloadReportWorkbook("simex-employees.xlsx", {
              title: "Employee directory",
              context: site.name,
              headers: [
                "Employee ID",
                "Name",
                "Designation",
                "Staff Type",
                "Team",
                "Employment type",
                "Joining date",
                "Status",
                "Mobile",
              ],
              rows: rows.map((e) => [
                e.employee_code,
                e.full_name,
                e.designation,
                e.staff_type,
                teamName.get(e.team_id ?? "") ?? "",
                TYPE_TEXT[e.employment_type] ?? e.employment_type,
                e.joining_date,
                EMPLOYEE_STATUS_LABELS[e.status as EmployeeStatus] ?? e.status,
                e.mobile_number,
              ]),
              types: ["text", undefined, undefined, undefined, undefined, undefined, "date"],
            }).catch(() => toast.error("The employee workbook could not be exported."))
          }
        >
          <Download /> Download employees
        </Button>
      </PageTitle>
      <PaymentAccessSettings />
      {employees.data.length === 0 ? (
        <Empty title="No employees at this site yet">
          <p>Add workers one at a time, or import your existing list from Excel or CSV.</p>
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
          <label className="mb-2 grid max-w-xs gap-1 text-sm">
            Staff Type
            <select
              className={inputClass}
              value={staffFilter}
              onChange={(e) => {
                setStaffFilter(e.target.value);
                setShown(PAGE);
              }}
            >
              <option value="all">All Staff Types</option>
              <option value="none">Unspecified</option>
              {staffTypes.map((staff) => (
                <option key={staff} value={staff}>
                  {staff}
                </option>
              ))}
            </select>
          </label>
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
            {isAdmin && site.department !== "head_office" && selected.length > 0 && (
              <Button variant="outline" onClick={() => setWorkSettings(selected)}>
                Working arrangements ({selected.length})
              </Button>
            )}
            {selected.length > 0 && (
              <p className="font-medium" aria-live="polite">
                {selected.length} selected
              </p>
            )}
          </div>
          {selected.length > 0 && (
            <div className="mb-3 flex flex-wrap gap-2 rounded-lg border bg-card p-2">
              <div className="flex w-full flex-wrap items-end gap-2">
                <label className="grid gap-1 text-sm">
                  Staff Type for selected employees
                  <input
                    className={inputClass}
                    maxLength={80}
                    value={bulkStaffType}
                    onChange={(e) => setBulkStaffType(e.target.value)}
                    placeholder="Type a value or leave blank to clear"
                  />
                </label>
                <Button
                  type="button"
                  variant="outline"
                  disabled={classifying}
                  onClick={() => void classifySelected()}
                >
                  Apply Staff Type
                </Button>
              </div>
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
                    {e.staff_type ? ` · ${e.staff_type}` : ""}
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
        <EmployeeProfile
          employee={profile}
          site={site}
          team={teamName.get(profile.team_id ?? "") ?? "No team"}
          {...(profile.status !== "archived"
            ? {
                onEdit: () => {
                  setProfile(null);
                  setEditing({ employee: profile, mode: "edit" });
                },
              }
            : {})}
          {...(isAdmin && site.department !== "head_office" && profile.status !== "archived"
            ? {
                onWorkSettings: () => {
                  setWorkSettings([profile]);
                  setProfile(null);
                },
              }
            : {})}
          onClose={() => setProfile(null)}
        />
      ) : null}
      {workSettings.length > 0 && (
        <EmployeeWorkSettings
          site={site.id}
          people={workSettings}
          onClose={() => setWorkSettings([])}
        />
      )}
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
    staff_type: employee?.staff_type ?? "",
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
  const [details, setDetails] = useState<ProfileDetails>(
    (employee?.profile_details ?? {}) as ProfileDetails,
  );
  const [payment, setPayment] = useState<PaymentDetails>({});
  const paymentAccess = useEmployeePaymentAccess(form.site_id);
  const canEnterPayment = !employee && paymentAccess.isSuccess && paymentAccess.data.allowed;
  const set = (key: keyof typeof form, value: string) =>
    setForm((f) => ({ ...f, [key]: value, ...(key === "site_id" ? { team_id: "" } : {}) }));
  const save = async () => {
    if (!form.employee_code.trim() || !form.full_name.trim())
      return void toast.error("Enter the employee ID and name.");
    const cleanedProfile = cleanProfile(details);
    const cleanedPayment = cleanPayment(payment);
    const hasPayment = !employee && Object.keys(cleanedPayment).length > 0;
    const issue =
      !transfer &&
      (profileIssue(cleanedProfile) ||
        (hasPayment &&
          (!canEnterPayment
            ? "Payment details need explicit access at this location."
            : paymentIssue(cleanedPayment))));
    if (issue) return void toast.error(issue);
    const changedMobile = form.mobile_number.trim() !== (employee?.mobile_number ?? "");
    if (!transfer && changedMobile && form.mobile_number.trim() && !validMobile(form.mobile_number))
      return void toast.error("Enter a valid Bangladesh mobile number.");
    const values = {
      ...form,
      mobile_number: changedMobile ? cleanMobile(form.mobile_number) : form.mobile_number,
      profile_details: cleanedProfile,
      staff_type: form.staff_type.trim() || null,
      employee_code: form.employee_code.trim(),
      full_name: form.full_name.trim(),
      joining_date: form.joining_date || null,
      team_id: form.team_id || null,
    };
    if (transfer && form.site_id === employee?.site_id)
      return void toast.error("Choose a different site for the transfer.");
    setBusy(true);
    const result = hasPayment
      ? await importEmployeesWithPayment(values.site_id, [{ ...values, payment: cleanedPayment }])
          .then((saved) => ({ data: saved[0], error: null }))
          .catch((error: unknown) => ({ data: null, error }))
      : employee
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
    key: "employee_code" | "full_name" | "designation" | "staff_type" | "mobile_number",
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
              {text("staff_type", "Staff Type", 80)}
              {text("designation", "Designation", 80)}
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
        {!transfer && (
          <section className="grid gap-3 rounded-lg border p-3">
            <h3 className="font-semibold">Additional employee information</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              {(Object.keys(PROFILE_FIELDS) as (keyof ProfileDetails)[]).map((key) => (
                <Field key={key} label={PROFILE_FIELDS[key]} htmlFor={`emp-details-${key}`}>
                  <Input
                    id={`emp-details-${key}`}
                    className="h-11"
                    maxLength={500}
                    value={details[key] ?? ""}
                    inputMode={
                      key === "emergency_mobile" ? "tel" : key === "email" ? "email" : "text"
                    }
                    onChange={(event) => setDetails({ ...details, [key]: event.target.value })}
                  />
                </Field>
              ))}
            </div>
          </section>
        )}
        {canEnterPayment && (
          <section className="grid gap-3 rounded-lg border p-3">
            <h3 className="font-semibold">Payment information</h3>
            <PaymentFields value={payment} change={setPayment} />
          </section>
        )}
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
