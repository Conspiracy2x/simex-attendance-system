import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { useSiteOffice } from "@/components/site-office/context";
import {
  Empty,
  Field,
  PageTitle,
  Pill,
  WithSite,
  decisionTone,
  inputClass,
} from "@/components/site-office/ui";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { supabase } from "@/integrations/supabase/client";
import {
  fetchEmployees,
  fetchHolidays,
  fetchLeaves,
  friendlyError,
  soKeys,
  type Employee,
  type Leave,
  type Site,
} from "@/lib/site-office";

export const Route = createFileRoute("/_authenticated/site-office/leave")({
  head: () => ({
    meta: [
      { title: "Leave & holidays — SIMEX Attendance System" },
      { name: "description", content: "Manage SIMEX worker leave, holidays and rest days." },
      { property: "og:title", content: "Leave & holidays — SIMEX Attendance System" },
      { property: "og:description", content: "Manage SIMEX worker leave, holidays and rest days." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: () => <WithSite>{(site) => <LeaveView key={site.id} site={site} />}</WithSite>,
});

const LEAVE_TYPES: Record<string, string> = {
  casual: "Casual",
  sick: "Sick",
  annual: "Annual",
  unpaid: "Unpaid",
  other: "Other",
};
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function LeaveView({ site }: { site: Site }) {
  const { isAdmin, access, now } = useSiteOffice();
  const queryClient = useQueryClient();
  const leaves = useQuery({
    queryKey: soKeys.leaves(site.id),
    queryFn: () => fetchLeaves(site.id),
  });
  const employees = useQuery({
    queryKey: soKeys.employees(site.id),
    queryFn: () => fetchEmployees(site.id),
  });
  const holidays = useQuery({ queryKey: soKeys.holidays, queryFn: fetchHolidays });
  const [creating, setCreating] = useState(false);
  const [holiday, setHoliday] = useState({
    day: now.date,
    name: "",
    scope: "company",
    kind: "holiday",
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: soKeys.all });
  const decide = async (l: Leave, status: "approved" | "rejected") => {
    const { error } = await supabase.from("leave_requests").update({ status }).eq("id", l.id);
    if (error)
      return void toast.error("The decision was not saved.", { description: friendlyError(error) });
    await refresh();
  };
  const addHoliday = async () => {
    if (!holiday.day || !holiday.name.trim()) return void toast.error("Enter the date and a name.");
    const { error } = await supabase.from("holidays").insert({
      day: holiday.day,
      name: holiday.name.trim(),
      kind: holiday.kind,
      site_id: site.department === "head_office" || holiday.scope === "site" ? site.id : null,
      created_by: access.userId,
    });
    if (error)
      return void toast.error("The day was not saved.", { description: friendlyError(error) });
    setHoliday((h) => ({ ...h, name: "" }));
    await refresh();
  };
  const removeHoliday = async (id: string) => {
    const { error } = await supabase.from("holidays").delete().eq("id", id);
    if (error)
      return void toast.error("The day was not removed.", { description: friendlyError(error) });
    await refresh();
  };
  if (leaves.isPending || employees.isPending || holidays.isPending) return <PanelLoading />;
  if (leaves.isError || employees.isError || holidays.isError)
    return (
      <PanelError
        onRetry={() =>
          void Promise.all([leaves.refetch(), employees.refetch(), holidays.refetch()])
        }
      />
    );
  const name = (id: string) => employees.data.find((e) => e.id === id)?.full_name ?? "Worker";
  const days = holidays.data.filter(
    (h) => (site.department !== "head_office" && h.site_id === null) || h.site_id === site.id,
  );
  return (
    <div>
      <PageTitle
        title="Leave & holidays"
        description="Approved leave, holidays and rest days are not counted as absence."
      />
      <Tabs defaultValue="leave">
        <TabsList className="grid h-auto w-full grid-cols-2 sm:inline-grid sm:w-auto">
          <TabsTrigger value="leave" className="h-10">
            Leave
          </TabsTrigger>
          <TabsTrigger value="holidays" className="h-10">
            Holidays & working days
          </TabsTrigger>
        </TabsList>
        <TabsContent value="leave" className="mt-4">
          <Button type="button" className="mb-3 h-11" onClick={() => setCreating(true)}>
            <Plus className="size-4" aria-hidden="true" /> Register leave
          </Button>
          {leaves.data.length === 0 ? (
            <Empty title="No leave registered" />
          ) : (
            <ul className="grid gap-2">
              {leaves.data.slice(0, 200).map((l) => (
                <li
                  key={l.id}
                  className="grid gap-2 rounded-lg border bg-card p-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">{name(l.employee_id)}</p>
                    <p className="text-xs text-muted-foreground">
                      {LEAVE_TYPES[l.leave_type] ?? l.leave_type} ·{" "}
                      {l.start_date === l.end_date
                        ? l.start_date
                        : `${l.start_date} to ${l.end_date}`}{" "}
                      · {l.half_day ? "half day" : "full day"}
                      {l.reason ? ` · ${l.reason}` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Pill tone={decisionTone(l.status)}>
                      {l.status === "pending"
                        ? "Waiting"
                        : l.status === "approved"
                          ? "Approved"
                          : "Rejected"}
                    </Pill>
                    {isAdmin && l.status === "pending" ? (
                      <>
                        <Button
                          type="button"
                          className="h-10"
                          onClick={() => void decide(l, "approved")}
                        >
                          Approve
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          className="h-10"
                          onClick={() => void decide(l, "rejected")}
                        >
                          Reject
                        </Button>
                      </>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </TabsContent>
        <TabsContent value="holidays" className="mt-4 grid gap-4">
          <p className="text-sm text-muted-foreground">
            {site.department === "head_office"
              ? "The Head Office schedule sets weekly rest days. Add office holidays here."
              : `Weekly rest days at ${site.name}: ${WEEKDAYS.filter((_, i) => !site.working_days.includes(i)).join(", ") || "none"}. Admins change them under Sites.`}
          </p>
          {isAdmin ? (
            <div className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-2 lg:grid-cols-[auto_minmax(0,1fr)_auto_auto_auto] lg:items-end">
              <Field label="Date" htmlFor="hol-day">
                <input
                  id="hol-day"
                  type="date"
                  className={inputClass}
                  value={holiday.day}
                  onChange={(e) => setHoliday((h) => ({ ...h, day: e.target.value }))}
                />
              </Field>
              <Field label="Name" htmlFor="hol-name">
                <Input
                  id="hol-name"
                  className="h-11"
                  maxLength={120}
                  value={holiday.name}
                  onChange={(e) => setHoliday((h) => ({ ...h, name: e.target.value }))}
                />
              </Field>
              {site.department !== "head_office" && (
                <Field label="Applies to" htmlFor="hol-scope">
                  <select
                    id="hol-scope"
                    className={inputClass}
                    value={holiday.scope}
                    onChange={(e) => setHoliday((h) => ({ ...h, scope: e.target.value }))}
                  >
                    <option value="company">Whole company</option>
                    <option value="site">This site only</option>
                  </select>
                </Field>
              )}
              <Field label="Type" htmlFor="hol-kind">
                <select
                  id="hol-kind"
                  className={inputClass}
                  value={holiday.kind}
                  onChange={(e) => setHoliday((h) => ({ ...h, kind: e.target.value }))}
                >
                  <option value="holiday">Holiday</option>
                  <option value="working_day">Exceptional working day</option>
                </select>
              </Field>
              <Button type="button" className="h-11" onClick={() => void addHoliday()}>
                Add
              </Button>
            </div>
          ) : null}
          {days.length === 0 ? (
            <Empty title="No holidays or exceptional working days" />
          ) : (
            <ul className="grid gap-2">
              {days.map((h) => (
                <li
                  key={h.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg border bg-card p-3 text-sm"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">
                      {h.day} · {h.name}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {h.kind === "holiday" ? "Holiday" : "Exceptional working day"} ·{" "}
                      {h.site_id ? "this site only" : "whole company"}
                    </p>
                  </div>
                  {isAdmin ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10"
                      aria-label={`Remove ${h.name}`}
                      onClick={() => void removeHoliday(h.id)}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </TabsContent>
      </Tabs>
      {creating ? (
        <LeaveDialog site={site} employees={employees.data} onClose={() => setCreating(false)} />
      ) : null}
    </div>
  );
}

function LeaveDialog({
  site,
  employees,
  onClose,
}: {
  site: Site;
  employees: Employee[];
  onClose: () => void;
}) {
  const { now, access } = useSiteOffice();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    employee_id: "",
    leave_type: "casual",
    start_date: now.date,
    end_date: now.date,
    reason: "",
  });
  const [half, setHalf] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!form.employee_id) return void toast.error("Choose the employee.");
    if (!form.start_date || !form.end_date || form.end_date < form.start_date)
      return void toast.error("The last day cannot be before the first day.");
    if (half && form.start_date !== form.end_date)
      return void toast.error("Half-day leave is for a single date.");
    if (!access.userId) return;
    setBusy(true);
    const { error } = await supabase.from("leave_requests").insert({
      ...form,
      reason: form.reason.trim(),
      half_day: half,
      site_id: site.id,
      requested_by: access.userId,
    });
    setBusy(false);
    if (error)
      return void toast.error("The leave was not registered.", {
        description: friendlyError(error),
      });
    toast.success("Leave registered. It counts once an Admin approves it.");
    await queryClient.invalidateQueries({ queryKey: soKeys.all });
    onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Register leave</DialogTitle>
          <DialogDescription>{site.name}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Employee" htmlFor="lv-employee" className="sm:col-span-2">
            <select
              id="lv-employee"
              className={inputClass}
              value={form.employee_id}
              onChange={(e) => setForm((f) => ({ ...f, employee_id: e.target.value }))}
            >
              <option value="">Choose…</option>
              {employees
                .filter((e) => e.status === "active")
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.full_name} ({e.employee_code})
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Leave type" htmlFor="lv-type" className="sm:col-span-2">
            <select
              id="lv-type"
              className={inputClass}
              value={form.leave_type}
              onChange={(e) => setForm((f) => ({ ...f, leave_type: e.target.value }))}
            >
              {Object.entries(LEAVE_TYPES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
          <Field label="First day" htmlFor="lv-start">
            <input
              id="lv-start"
              type="date"
              className={inputClass}
              value={form.start_date}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  start_date: e.target.value,
                  end_date: f.end_date < e.target.value ? e.target.value : f.end_date,
                }))
              }
            />
          </Field>
          <Field label="Last day" htmlFor="lv-end">
            <input
              id="lv-end"
              type="date"
              className={inputClass}
              value={form.end_date}
              min={form.start_date}
              onChange={(e) => setForm((f) => ({ ...f, end_date: e.target.value }))}
            />
          </Field>
          <label className="flex min-h-11 items-center gap-3 rounded-md border px-3 text-sm sm:col-span-2">
            <Checkbox checked={half} onCheckedChange={(c) => setHalf(c === true)} /> Half-day leave
          </label>
          <Field label="Reason (optional)" htmlFor="lv-reason" className="sm:col-span-2">
            <Input
              id="lv-reason"
              className="h-11"
              maxLength={200}
              value={form.reason}
              onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
            />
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
            {busy ? "Saving…" : "Register leave"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
