import { nextWorkDate } from "@/lib/site-shifts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Plus } from "lucide-react";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { TimeField } from "@/components/site-office/time-field";
import {
  EVENTS,
  EVENT_LABELS,
  dhakaInstant,
  formatInstant,
  type EventType,
} from "@/lib/attendance-rules";
import {
  fetchCorrections,
  fetchDays,
  fetchEmployees,
  fetchStaff,
  friendlyError,
  soKeys,
  type Correction,
  type Employee,
  type Site,
} from "@/lib/site-office";

export const Route = createFileRoute("/_authenticated/site-office/corrections")({
  head: () => ({
    meta: [
      { title: "Corrections — SIMEX Attendance System" },
      { name: "description", content: "Request and review SIMEX attendance corrections." },
      { property: "og:title", content: "Corrections — SIMEX Attendance System" },
      { property: "og:description", content: "Request and review SIMEX attendance corrections." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: () => <WithSite>{(site) => <CorrectionsView key={site.id} site={site} />}</WithSite>,
});

const clock = (iso: string | null) => (iso ? formatInstant(iso, true) : "nothing recorded");

function CorrectionsView({ site }: { site: Site }) {
  const { isAdmin, access } = useSiteOffice();
  const queryClient = useQueryClient();
  const corrections = useQuery({
    queryKey: soKeys.corrections(site.id),
    queryFn: () => fetchCorrections(site.id),
  });
  const employees = useQuery({
    queryKey: soKeys.employees(site.id),
    queryFn: () => fetchEmployees(site.id),
  });
  const staff = useQuery({ queryKey: soKeys.staff, queryFn: fetchStaff });
  const [creating, setCreating] = useState(false);
  const decide = async (c: Correction, status: "approved" | "rejected") => {
    const { error } = await supabase
      .from("attendance_corrections")
      .update({ status })
      .eq("id", c.id);
    if (error)
      return void toast.error("The decision was not saved.", { description: friendlyError(error) });
    toast.success(
      status === "approved"
        ? "Correction approved. Reports now use the corrected time."
        : "Correction rejected.",
    );
    await queryClient.invalidateQueries({ queryKey: soKeys.all });
  };
  if (corrections.isPending || employees.isPending) return <PanelLoading />;
  if (corrections.isError || employees.isError)
    return (
      <PanelError onRetry={() => void Promise.all([corrections.refetch(), employees.refetch()])} />
    );
  const name = (id: string) => employees.data.find((e) => e.id === id)?.full_name ?? "Worker";
  const who = (id: string | null) =>
    staff.data?.find((s) => s.user_id === id)?.full_name ?? "a manager";
  return (
    <div>
      <PageTitle
        title="Corrections"
        description="Requests to fix a wrong or missing attendance time. The original record is never changed; an approved correction is stored beside it."
      >
        <Button type="button" className="h-11" onClick={() => setCreating(true)}>
          <Plus className="size-4" aria-hidden="true" /> Request correction
        </Button>
      </PageTitle>
      {corrections.data.length === 0 ? (
        <Empty title="No correction requests" />
      ) : (
        <ul className="grid gap-2">
          {corrections.data.map((c) => (
            <li
              key={c.id}
              className="grid gap-2 rounded-lg border bg-card p-4 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
            >
              <div className="min-w-0">
                <p className="font-medium text-foreground">
                  {name(c.employee_id)} · {c.work_date} · {EVENT_LABELS[c.event as EventType]}
                </p>
                <p className="mt-1 text-muted-foreground">
                  Original: {clock(c.original_time)} → Proposed:{" "}
                  {c.remove ? "remove this record" : clock(c.proposed_time)}
                </p>
                <p className="mt-1 text-muted-foreground">Reason: {c.reason}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Requested by {who(c.requested_by)}
                  {c.reviewed_by ? ` · decided by ${who(c.reviewed_by)}` : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Pill tone={decisionTone(c.status)}>
                  {c.status === "pending"
                    ? "Waiting"
                    : c.status === "approved"
                      ? "Approved"
                      : "Rejected"}
                </Pill>
                {c.status === "pending" && isAdmin ? (
                  c.requested_by === access.userId ? (
                    <span className="text-xs text-muted-foreground">
                      Another Admin must decide your own request
                    </span>
                  ) : (
                    <>
                      <Button
                        type="button"
                        className="h-10"
                        onClick={() => void decide(c, "approved")}
                      >
                        Approve
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="h-10"
                        onClick={() => void decide(c, "rejected")}
                      >
                        Reject
                      </Button>
                    </>
                  )
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {creating ? (
        <CorrectionDialog
          site={site}
          employees={employees.data}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </div>
  );
}

function CorrectionDialog({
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
  const [employeeId, setEmployeeId] = useState("");
  const [date, setDate] = useState(now.date);
  const [event, setEvent] = useState<EventType>("final_out");
  const [action, setAction] = useState<"set" | "remove">("set");
  const [time, setTime] = useState("17:00");
  const [followingDay, setFollowingDay] = useState(false);
  const attendance = useQuery({
    queryKey: [...soKeys.days(site.id, date, date), "correction", employeeId],
    queryFn: () => fetchDays(date, date, site.id, employeeId),
    enabled: !!employeeId && !!date,
  });
  const night = attendance.data?.[0]?.shiftType === "night";

  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!employeeId) return void toast.error("Choose the employee.");
    if (!date || date > now.date) return void toast.error("Choose today or an earlier date.");
    if (action === "set" && !/^\d{2}:\d{2}$/.test(time))
      return void toast.error("Enter the correct time.");
    if (reason.trim().length < 5)
      return void toast.error("Explain the reason for this correction.");
    if (!access.userId) return;
    setBusy(true);
    const { error } = await supabase.from("attendance_corrections").insert({
      employee_id: employeeId,
      site_id: site.id,
      work_date: date,
      event,
      remove: action === "remove",
      proposed_time:
        action === "set"
          ? dhakaInstant(night && followingDay ? nextWorkDate(date, 1) : date, time)
          : null,
      reason: reason.trim(),
      requested_by: access.userId,
    });
    setBusy(false);
    if (error)
      return void toast.error("The request was not sent.", { description: friendlyError(error) });
    toast.success("Correction requested.");
    await queryClient.invalidateQueries({ queryKey: soKeys.all });
    onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Request a correction</DialogTitle>
          <DialogDescription>
            An Admin or the Developer decides the request. The currently recorded time is saved with
            it automatically.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Employee" htmlFor="cor-employee" className="sm:col-span-2">
            <select
              id="cor-employee"
              className={inputClass}
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
            >
              <option value="">Choose…</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.full_name} ({e.employee_code})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Attendance date" htmlFor="cor-date">
            <input
              id="cor-date"
              type="date"
              className={inputClass}
              value={date}
              max={now.date}
              onChange={(e) => setDate(e.target.value)}
            />
          </Field>
          <Field label="Event" htmlFor="cor-event">
            <select
              id="cor-event"
              className={inputClass}
              value={event}
              onChange={(e) => setEvent(e.target.value as EventType)}
            >
              {EVENTS.map((ev) => (
                <option key={ev} value={ev}>
                  {EVENT_LABELS[ev]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Correction" htmlFor="cor-action">
            <select
              id="cor-action"
              className={inputClass}
              value={action}
              onChange={(e) => setAction(e.target.value === "remove" ? "remove" : "set")}
            >
              <option value="set">Set the correct time</option>
              <option value="remove">Remove a wrong record</option>
            </select>
          </Field>
          {action === "set" ? (
            <Field label="Correct time (Bangladesh)" htmlFor="cor-time">
              <TimeField id="cor-time" label="Correct time" value={time} onChange={setTime} />
              {night && (
                <label className="flex min-h-10 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={followingDay}
                    onChange={(event) => setFollowingDay(event.target.checked)}
                  />
                  Night Shift punch is on the following calendar day
                </label>
              )}
            </Field>
          ) : null}
          <Field label="Reason" htmlFor="cor-reason" className="sm:col-span-2">
            <Textarea
              id="cor-reason"
              rows={3}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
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
            {busy ? "Sending…" : "Send request"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
