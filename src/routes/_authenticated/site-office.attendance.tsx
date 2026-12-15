import { employeeShiftPolicy, workPolicyOn } from "@/lib/employee-work-policy";
import {
  nextWorkDate,
  shiftClock,
  shiftClosingMinute,
  shiftPolicy,
  suggestLiveShift,
} from "@/lib/site-shifts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowRight,
  Camera,
  Check,
  CheckCircle2,
  Users,
  UserRound,
  ListChecks,
  ChevronLeft,
  Clock,
  Image as ImageIcon,
  Loader2,
  LocateFixed,
  MapPin,
  QrCode,
  Search,
  TriangleAlert,
} from "lucide-react";
import { useCallback, useDeferredValue, useMemo, useState } from "react";
import { toast } from "sonner";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { CameraCapture, type CapturedPhoto } from "@/components/site-office/camera-capture";
import { HistoricalAttendanceLink } from "@/components/site-office/historical-attendance-link";
import { useSiteOffice } from "@/components/site-office/context";
import { useEmployees, useStaff, useTeams } from "@/components/site-office/queries";
import { QrAttendance } from "@/components/site-office/qr-attendance";
import { useSubmitQueue, type SubmitJob } from "@/components/site-office/submit-queue";
import {
  AttendanceTotals,
  Empty,
  Field,
  Notice,
  PageTitle,
  Pill,
  inputClass,
} from "@/components/site-office/ui";
import { useManualAttendanceAccess } from "@/components/site-office/manual-attendance-access";
import { ManualAttendance } from "@/components/site-office/manual-attendance";
import { WithSite } from "@/components/site-office/ui";
import { useDayBoard } from "@/components/site-office/use-day-board";
import { useLocationGate, type LocationGate } from "@/components/site-office/use-gps";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import {
  EVENTS,
  EVENT_LABELS,
  NO_EVENTS,
  eligibleFor,
  formatClock,
  formatDate,
  formatInstant,
  isCheckedIn,
  isOnBreak,
  toMinutes,
  opensAt,
  resolvePolicy,
  sessionInfo,
  rulesForDate,
  type DayEvents,
  type EventType,
} from "@/lib/attendance-rules";
import {
  fetchBatches,
  fetchDays,
  fetchCalendar,
  friendlyError,
  indexDays,
  dayKey,
  refreshAttendance,
  soKeys,
  unwrap,
  type Batch,
  type Employee,
  type Site,
  type Team,
} from "@/lib/site-office";
import { cn } from "@/lib/utils";
import { enableScanSound } from "@/lib/scan-sound";

export const Route = createFileRoute("/_authenticated/site-office/attendance")({
  head: () => ({
    meta: [
      { title: "Take attendance — SIMEX Attendance System" },
      {
        name: "description",
        content:
          "Record SIMEX site attendance with worker selection, a live photograph and location verification.",
      },
      { property: "og:title", content: "Take attendance — SIMEX Attendance System" },
      {
        property: "og:description",
        content:
          "Record SIMEX site attendance with worker selection, a live photograph and location verification.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  validateSearch: (search: Record<string, unknown>): { manual?: boolean } =>
    search["manual"] === true ? { manual: true } : {},
  component: AttendanceRoute,
});

function AttendanceRoute() {
  const { manual } = Route.useSearch();
  return (
    <WithSite>
      {(site) =>
        manual ? (
          <ManualAttendance key={site.id} site={site} />
        ) : (
          <AttendanceView key={site.id} site={site} />
        )
      }
    </WithSite>
  );
}

function ManualAttendanceLink({ site }: { site: Site }) {
  const permission = useManualAttendanceAccess(site.id);
  return permission.isSuccess && permission.data ? (
    <Button asChild variant="outline">
      <Link to="/site-office/attendance" search={{ manual: true }} aria-label="Manual attendance">
        Manual entry
      </Link>
    </Button>
  ) : null;
}

type Mode = "team" | "custom" | "individual" | "qr";
const MODE_TEXT: Record<Mode, string> = {
  team: "Team",
  custom: "Custom group",
  individual: "Individual",
  qr: "QR scan",
};
const MODE_ICON = { team: Users, custom: ListChecks, individual: UserRound, qr: QrCode } as const;

function AttendanceView({ site }: { site: Site }) {
  const { now, online, isAdmin, access } = useSiteOffice();
  const queue = useSubmitQueue();
  const daily = useDayBoard(site, now.date);
  const totals = useMemo(() => {
    if (!daily.board) return null;
    const roster = daily.board.rows.filter((row) => row.e.status === "active");
    return {
      employees: roster.length,
      present: roster.filter(
        ({ s, f }) => f.present || s.status === "present" || s.status === "half_day",
      ).length,
      absent: roster.filter(({ s }) => s.status === "absent").length,
      late: roster.filter(({ f }) => f.late > 0).length,
      leave: roster.filter(({ s }) => s.status === "leave").length,
      unrecorded: roster.filter(({ s }) => s.status === "pending").length,
    };
  }, [daily.board]);
  const [shiftChoice, setShiftChoice] = useState<"auto" | "day" | "night">("auto");
  const [pinnedShift, setPinnedShift] = useState<"day" | "night" | null>(null);
  const [lockedDate, setLockedDate] = useState<string | null>(null);
  const priorDate = nextWorkDate(now.date, -1);
  const calendar = useQuery({
    queryKey: ["site-office", "shift-clock-policy", site.id, priorDate, now.date],
    queryFn: () => fetchCalendar(site.id, priorDate, now.date),
  });
  const currentPolicy = calendar.data
    ? rulesForDate(calendar.data.versions, now.date).policy
    : resolvePolicy(site.policy);
  const previousPolicy = calendar.data
    ? rulesForDate(calendar.data.versions, priorDate).policy
    : currentPolicy;
  const suggestedShift = suggestLiveShift(now.minutes, currentPolicy, previousPolicy);
  const shift = pinnedShift ?? (shiftChoice === "auto" ? suggestedShift : shiftChoice);
  const clock = shiftClock(now.date, now.minutes, shiftPolicy(previousPolicy, shift), shift);
  const policy = shiftPolicy(clock.date === priorDate ? previousPolicy : currentPolicy, shift);
  const workDate = lockedDate ?? clock.date;
  const employees = useEmployees(site.id);
  const teams = useTeams(site.id);
  const days = useQuery({
    queryKey: soKeys.days(site.id, workDate, workDate),
    queryFn: () => fetchDays(workDate, workDate, site.id),
    refetchInterval: 30000,
  });
  const switchingMorning =
    shiftChoice === "auto" &&
    suggestedShift === "day" &&
    now.minutes < shiftClosingMinute(shiftPolicy(previousPolicy, "night")) - 1440;
  const yesterday = useQuery({
    queryKey: soKeys.days(site.id, priorDate, priorDate),
    queryFn: () => fetchDays(priorDate, priorDate, site.id),
    enabled: switchingMorning && pinnedShift === null,
  });
  const unfinished = (row: DayEvents) => isCheckedIn(row) || isOnBreak(row);
  const overlappingSessions =
    shiftChoice === "auto" &&
    pinnedShift === null &&
    ((switchingMorning &&
      (yesterday.data ?? []).some(
        (row) => row.shiftType === "night" && !row.reviewed && unfinished(row),
      )) ||
      (now.minutes >= toMinutes(shiftPolicy(currentPolicy, "night").morningOpen) &&
        (days.data ?? []).some(
          (row) => row.shiftType === "day" && !row.reviewed && unfinished(row),
        )));
  const gate = useLocationGate(site);

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  // The session follows the clock. `override` is the manager's exceptional choice and
  // `locked` pins the event of a capture in progress so a session change cannot alter it.
  const session = useMemo(() => sessionInfo(clock.minutes, policy), [clock.minutes, policy]);
  const [override, setOverride] = useState<EventType | null>(null);
  const [locked, setLocked] = useState<EventType | null>(null);
  const [exceptional, setExceptional] = useState(false);
  const event = locked ?? override ?? session.event;
  const opening = opensAt(event, policy);
  const notOpen =
    (!calendar.isSuccess && shiftChoice === "auto") ||
    (switchingMorning && pinnedShift === null && !yesterday.isSuccess) ||
    overlappingSessions ||
    (opening !== null && clock.minutes < opening) ||
    (shift === "night" && (!calendar.isSuccess || clock.minutes >= shiftClosingMinute(policy))) ||
    (lockedDate !== null && lockedDate !== clock.date);
  const [mode, setMode] = useState<Mode>("team");
  const [teamId, setTeamId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search).trim().toLowerCase();
  const [photos, setPhotos] = useState<CapturedPhoto[]>([]);
  const [scanning, setScanning] = useState(false);
  const [clientRef, setClientRef] = useState(() => crypto.randomUUID());

  const today = useMemo(() => indexDays(days.data ?? []), [days.data]);
  const eventsOf = useCallback(
    (id: string): DayEvents => today.get(dayKey(id, workDate)) ?? NO_EVENTS,
    [today, workDate],
  );
  const active = useMemo(
    () =>
      (employees.data ?? [])
        .filter((e) => e.status === "active")
        .map((e) => ({ ...e, haystack: `${e.full_name} ${e.employee_code}`.toLowerCase() })),
    [employees.data],
  );
  // Workers already on their way to the server for this event are not offered again.
  const inFlight = useMemo(() => {
    const ids = new Set<string>();
    for (const row of today.values()) {
      if ((row.shiftType ?? "day") !== shift) ids.add(row.employeeId);
    }
    for (const j of queue.jobs) {
      if (j.siteId !== site.id || j.date !== workDate || j.event !== event) continue;
      // A QR scan the server refused can simply be scanned again.
      if (j.mode === "qr" && j.status === "failed") continue;
      const skipped = new Set(j.result?.skipped.map((x) => x.employee_id) ?? []);
      for (const id of j.employeeIds) if (!skipped.has(id)) ids.add(id);
    }
    return ids;
  }, [queue.jobs, site.id, workDate, event, shift, today]);
  const canRecord = useCallback(
    (e: Employee) => !inFlight.has(e.id) && eligibleFor(event, eventsOf(e.id)),
    [event, eventsOf, inFlight],
  );
  const activeTeams = useMemo(
    () => (teams.data ?? []).filter((t) => t.status === "active"),
    [teams.data],
  );
  const teamStats = useMemo(() => {
    const count = new Map<string, { members: number; waiting: number }>();
    for (const e of active) {
      if (!e.team_id) continue;
      const c = count.get(e.team_id) ?? { members: 0, waiting: 0 };
      c.members++;
      if (canRecord(e)) c.waiting++;
      count.set(e.team_id, c);
    }
    return activeTeams.map((team) => ({
      team,
      ...(count.get(team.id) ?? { members: 0, waiting: 0 }),
    }));
  }, [activeTeams, active, canRecord]);
  const pool = useMemo(() => {
    const base = mode === "team" ? active.filter((e) => e.team_id === teamId) : active;
    return query
      ? base.filter((e) => e.haystack.includes(query) || e.qr_token.toLowerCase() === query)
      : base;
  }, [mode, active, teamId, query]);

  // The photographs now belong to the background submission, which releases them when it is dismissed.
  const startOver = useCallback(() => {
    setPhotos([]);
    setSelected(new Set());
    setSearch("");
    setLocked(null);
    setLockedDate(null);
    setPinnedShift(null);
    setOverride(null);
    setExceptional(false);
    setTeamId(null);
    setClientRef(crypto.randomUUID());
    setStep(1);
  }, []);

  const begin = (ids: string[]) => {
    setPinnedShift(shift);
    setLocked(event);
    setLockedDate(clock.date);
    setSelected(new Set(ids));
    setStep(2);
  };
  const chooseMode = (m: Mode) => {
    setMode(m);
    setTeamId(null);
    setSearch("");
  };
  const start = () => {
    if (notOpen || !gate.ok) return;
    setSearch("");
    if (mode === "qr") {
      setPinnedShift(shift);
      enableScanSound();
      return setScanning(true);
    }
    begin(
      mode === "team"
        ? active.filter((e) => e.team_id === teamId && canRecord(e)).map((e) => e.id)
        : [],
    );
  };
  const back = () => {
    if (step === 2) {
      setLocked(null);
      setLockedDate(null);
      setPinnedShift(null);
      setSelected(new Set());
      setTeamId(null);
      setStep(1);
    } else setStep(step === 4 ? 3 : 2);
  };
  const toggle = (id: string) =>
    setSelected((cur) => {
      if (mode === "individual") return new Set(cur.has(id) ? [] : [id]);
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const groupLabel =
    mode === "team" ? (activeTeams.find((t) => t.id === teamId)?.name ?? "Team") : MODE_TEXT[mode];
  const submit = async () => {
    if (!gate.ok || !gate.reading)
      return void toast.error("Attendance cannot be recorded.", { description: gate.message });
    const saved = await queue.enqueue({
      id: clientRef,
      siteId: site.id,
      date: workDate,
      ...(shift === "night" ? { shiftType: shift } : {}),
      teamId: mode === "team" ? teamId : null,
      mode,
      event,
      label: groupLabel,
      employeeIds: [...selected],
      latitude: gate.reading.latitude,
      longitude: gate.reading.longitude,
      accuracy: gate.reading.accuracy,
      gpsTakenAt: gate.reading.takenAt,
      photoWindowMin: policy.photoWindowMin,
      photos,
    });
    if (!saved) return;
    toast.message(
      online
        ? "Sending in the background. You can record the next group now."
        : "Saved on this device. Pending, not recorded until verified online.",
    );
    startOver();
  };

  if (employees.isPending || teams.isPending || days.isPending) return <PanelLoading />;
  if (employees.isError || teams.isError || days.isError)
    return (
      <PanelError
        onRetry={() => void Promise.all([employees.refetch(), teams.refetch(), days.refetch()])}
      />
    );
  if (site.status !== "active")
    return (
      <Empty title="This site is not active">
        <p>Attendance can only be recorded for active sites.</p>
      </Empty>
    );
  if (active.length === 0)
    return (
      <Empty title="No active workers at this site">
        <p>Add workers or import them from Excel before taking attendance.</p>
        <Button asChild className="h-11">
          <Link to="/site-office/employees">Go to Employees</Link>
        </Button>
      </Empty>
    );

  const nameOf = (id: string) => active.find((e) => e.id === id)?.full_name ?? "Unknown worker";
  const selectedList = active.filter((e) => selected.has(e.id));
  const siteJobs = queue.jobs.filter((j) => j.siteId === site.id && j.mode !== "qr");
  if (scanning)
    return (
      <div className="mx-auto max-w-3xl">
        <QrAttendance
          site={site}
          shiftType={shift}
          event={event}
          policy={policy}
          policyFor={(id) =>
            employeeShiftPolicy(
              workDate === priorDate ? previousPolicy : currentPolicy,
              shift,
              workPolicyOn(calendar.data?.workPolicies, id, workDate),
            )
          }
          date={workDate}
          nowMinutes={clock.minutes}
          opening={
            notOpen && opening !== null && clock.minutes < opening
              ? (opening ?? (shift === "night" ? 1440 : null))
              : null
          }
          online={online}
          employees={employees.data}
          eventsOf={eventsOf}
          inFlight={inFlight}
          gate={gate}
          onClose={() => {
            setScanning(false);
            setPinnedShift(null);
          }}
        />
      </div>
    );
  return (
    <div className="page-flow mx-auto max-w-6xl">
      <PageTitle
        title="Take attendance"
        description={`${site.name} · ${formatDate(now.date)} · ${formatClock(now.minutes)} Bangladesh time`}
      >
        <ManualAttendanceLink site={site} />
        <HistoricalAttendanceLink label="Import Excel" />
        <Button asChild variant="outline">
          <Link to="/site-office/reports">Download Excel</Link>
        </Button>
      </PageTitle>
      {step === 1 && (
        <div className="min-w-0">
          {daily.isError ? (
            <Notice tone="warn">
              Today’s totals couldn’t be loaded.{" "}
              <button type="button" className="underline" onClick={daily.retry}>
                Try again
              </button>
            </Notice>
          ) : totals ? (
            <AttendanceTotals {...totals} />
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              Loading today’s attendance totals…
            </p>
          )}
        </div>
      )}
      {siteJobs.length > 0 ? (
        <SendingList
          jobs={siteJobs}
          nameOf={nameOf}
          onRetry={queue.retry}
          onDismiss={queue.dismiss}
        />
      ) : null}
      {step > 1 && (
        <ol
          aria-label="Attendance progress"
          className="grid grid-cols-4 gap-2 rounded-xl border bg-card px-2 py-3"
        >
          {["Choose", "Workers", "Photo", "Confirm"].map((label, i) => (
            <li
              key={label}
              aria-current={step === i + 1 ? "step" : undefined}
              className="flex flex-col items-center gap-2 text-xs font-medium"
            >
              <span
                className={cn(
                  "grid size-8 place-items-center rounded-full border",
                  step > i + 1
                    ? "border-success bg-success/10 text-success"
                    : step === i + 1
                      ? "border-primary bg-primary text-primary-foreground"
                      : "bg-background text-muted-foreground",
                )}
              >
                {step > i + 1 ? <Check className="size-4" aria-hidden="true" /> : i + 1}
              </span>
              <span className={step === i + 1 ? "text-foreground" : "text-muted-foreground"}>
                {label}
              </span>
            </li>
          ))}
        </ol>
      )}
      {step > 1 ? (
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2">
          <Button type="button" variant="ghost" onClick={back} className="h-11 px-2">
            <ChevronLeft aria-hidden="true" /> Back
          </Button>
          <p className="min-w-0 break-words text-right text-sm font-medium text-foreground">
            {EVENT_LABELS[event]} · {groupLabel}
          </p>
        </div>
      ) : null}
      {step > 1 && event !== session.event && override === null ? (
        <p className="rounded-md border bg-muted px-3 py-2 text-sm text-muted-foreground">
          The session has moved on to {EVENT_LABELS[session.event]}. This capture stays as{" "}
          {EVENT_LABELS[event]}, as it was when you started.
        </p>
      ) : null}

      {step > 1 && !gate.ok ? (
        <div className="min-w-0">
          <LocationCard gate={gate} />
        </div>
      ) : null}

      {step === 1 ? (
        <div className="page-flow">
          <div className="grid min-w-0 gap-3 md:grid-cols-2">
            <section aria-live="polite" className="min-w-0 rounded-xl border bg-card px-4 py-4">
              <Field label="Shift type" htmlFor="live-shift" className="mb-3">
                <select
                  id="live-shift"
                  className={inputClass}
                  value={shiftChoice}
                  onChange={(e) => {
                    setShiftChoice(e.target.value as typeof shiftChoice);
                    setOverride(null);
                  }}
                >
                  <option value="auto">
                    Automatic · {suggestedShift === "night" ? "Night Shift" : "Day Shift"}
                  </option>
                  <option value="day">Day Shift</option>
                  <option value="night">Night Shift</option>
                </select>
              </Field>
              {overlappingSessions && (
                <p role="status" className="mb-2 text-sm text-muted-foreground">
                  A different shift is still open. Select Day Shift or Night Shift before
                  continuing.
                </p>
              )}
              {switchingMorning && yesterday.isError && (
                <p role="status" className="mb-2 text-sm text-muted-foreground">
                  The previous shift could not be checked. Choose the shift before continuing.
                </p>
              )}
              {shift === "night" && (
                <p className="mb-2 text-sm text-muted-foreground">
                  Work date {formatDate(workDate)}. Times after midnight belong to this shift.
                </p>
              )}
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                    <Clock className="size-4" aria-hidden="true" />{" "}
                    {override ? "Exceptional recording" : "Current session"}
                  </p>
                  <p className="mt-1 break-words text-lg font-semibold text-foreground">
                    {EVENT_LABELS[event]}
                  </p>
                </div>
                <p className="text-xs leading-5 text-muted-foreground">
                  Next: {session.next.label}
                  <br />
                  {formatClock(session.next.at)}
                  {session.next.tomorrow ? " tomorrow" : ""}
                </p>
              </div>
              {notOpen ? (
                <p className="mt-2 flex items-center gap-2 text-sm font-medium text-warning">
                  <TriangleAlert className="size-4 shrink-0" aria-hidden="true" /> Opens at{" "}
                  {formatClock(opening)}
                </p>
              ) : null}
              {exceptional || override ? (
                <Field label="Record a different event" htmlFor="exception-event" className="mt-3">
                  <select
                    id="exception-event"
                    className={inputClass}
                    value={override ?? "auto"}
                    onChange={(e) => {
                      const v = EVENTS.find((x) => x === e.target.value) ?? null;
                      setOverride(v === session.event ? null : v);
                      if (v === null) setExceptional(false);
                    }}
                  >
                    <option value="auto">Automatic — {EVENT_LABELS[session.event]}</option>
                    {EVENTS.filter((x) => x !== session.event).map((x) => (
                      <option key={x} value={x}>
                        {EVENT_LABELS[x]}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-muted-foreground">
                    The actual recording time is still saved.
                  </p>
                </Field>
              ) : (
                <Button
                  type="button"
                  variant="link"
                  onClick={() => setExceptional(true)}
                  className="mt-1 h-9 px-0 text-xs"
                >
                  Early departure or missed checkout?
                </Button>
              )}
            </section>
            <LocationCard gate={gate} />
          </div>
          <fieldset className="min-w-0">
            <legend className="mb-3 text-lg font-semibold">Who are you recording?</legend>
            <div
              className="grid grid-cols-2 gap-1.5 rounded-lg border bg-card p-1.5 sm:grid-cols-4"
              role="group"
              aria-label="Attendance method"
            >
              {(Object.keys(MODE_TEXT) as Mode[]).map((m) => {
                const Icon = MODE_ICON[m];
                return (
                  <Button
                    key={m}
                    type="button"
                    variant="ghost"
                    aria-pressed={mode === m}
                    onClick={() => chooseMode(m)}
                    className={cn(
                      "h-auto min-h-12 gap-2 whitespace-normal px-2 py-2",
                      mode === m
                        ? "bg-brand-soft text-primary hover:bg-brand-soft"
                        : "text-muted-foreground",
                    )}
                  >
                    <Icon aria-hidden="true" />
                    {MODE_TEXT[m]}
                  </Button>
                );
              })}
            </div>
          </fieldset>
          {mode === "team" ? (
            teamStats.length === 0 ? (
              <Empty title="No teams at this site yet">
                <p>Create teams of workers, or use Custom group to pick workers directly.</p>
                <Button asChild variant="outline" className="h-11">
                  <Link to="/site-office/teams">Go to Teams</Link>
                </Button>
              </Empty>
            ) : (
              <div className="grid gap-3">
                {teamStats.length > 6 ? (
                  <Input
                    aria-label="Search teams"
                    placeholder="Search teams"
                    className="h-11 bg-card"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                ) : null}
                <ul className="grid gap-2 sm:grid-cols-2">
                  {teamStats
                    .filter(({ team }) => team.name.toLowerCase().includes(query))
                    .map(({ team, members, waiting }) => (
                      <li key={team.id}>
                        <Button
                          type="button"
                          variant="outline"
                          aria-pressed={teamId === team.id}
                          disabled={waiting === 0 || notOpen}
                          onClick={() => setTeamId(team.id)}
                          className={cn(
                            "grid min-h-20 h-auto w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 whitespace-normal rounded-lg bg-card px-4 py-3 text-left",
                            teamId === team.id
                              ? "border-primary bg-brand-soft hover:bg-brand-soft"
                              : "",
                          )}
                        >
                          <span className="min-w-0">
                            <span className="block truncate font-medium text-foreground">
                              {team.name}
                            </span>
                            <span className="block text-xs text-muted-foreground">
                              {members} workers
                            </span>
                          </span>
                          <span className="flex items-center gap-2">
                            <Pill tone={waiting === 0 ? "good" : "neutral"}>
                              {waiting === 0 ? "All done" : `${waiting} ready`}
                            </Pill>
                            {teamId === team.id ? (
                              <CheckCircle2 className="size-5 text-primary" aria-hidden="true" />
                            ) : null}
                          </span>
                        </Button>
                      </li>
                    ))}
                </ul>
                {teamStats.every(({ team }) => !team.name.toLowerCase().includes(query)) ? (
                  <p className="text-sm text-muted-foreground">No teams match.</p>
                ) : null}
              </div>
            )
          ) : (
            <p className="text-sm text-muted-foreground">
              {mode === "custom"
                ? "Workers from any team"
                : mode === "qr"
                  ? "Scan each worker's QR code — no photograph needed"
                  : "One worker"}{" "}
              · {active.filter(canRecord).length} ready for {EVENT_LABELS[event].toLowerCase()}
            </p>
          )}
          <div className="attendance-action">
            <Button
              type="button"
              className="h-12 w-full text-base"
              disabled={
                !queue.ready ||
                notOpen ||
                !gate.ok ||
                (mode === "team" ? !teamId : !active.some(canRecord))
              }
              onClick={start}
            >
              {!gate.ok
                ? "Location must be verified first"
                : mode === "team"
                  ? teamId
                    ? "Continue with selected team"
                    : "Choose a team to continue"
                  : mode === "custom"
                    ? "Choose workers"
                    : mode === "qr"
                      ? "Start scanning"
                      : "Choose a worker"}
              <ArrowRight aria-hidden="true" />
            </Button>
          </div>
          <details className="border-t pt-3">
            <summary className="cursor-pointer py-2 text-sm font-medium text-muted-foreground">
              Submitted today
            </summary>
            <div className="pt-3">
              <TodayBatches
                site={site}
                teams={teams.data}
                isAdmin={isAdmin}
                userId={access.userId}
              />
            </div>
          </details>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="grid gap-3">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
            <h2 className="min-w-0 text-lg font-semibold">
              {mode === "individual" ? "Choose the worker" : "Confirm who is present"}
            </h2>
            <Pill tone="brand">{selected.size} selected</Pill>
          </div>
          {mode !== "team" || pool.length > 12 || search ? (
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-3.5 size-4 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                aria-label="Search workers"
                placeholder="Search name or employee ID"
                className="h-11 bg-card pl-9"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          ) : null}
          {mode !== "individual" ? (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-11"
                onClick={() =>
                  setSelected(
                    (cur) => new Set([...cur, ...pool.filter(canRecord).map((e) => e.id)]),
                  )
                }
              >
                Select all
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-11"
                onClick={() => setSelected(new Set())}
              >
                Clear
              </Button>
            </div>
          ) : null}
          <ul className="grid gap-2 sm:grid-cols-2">
            {pool.slice(0, 200).map((e) => {
              const ok = canRecord(e);
              return (
                <li key={e.id}>
                  <label
                    className={cn(
                      "grid min-h-14 grid-cols-[auto_minmax(0,1fr)] items-center gap-3 rounded-lg border bg-card px-4",
                      ok ? "" : "opacity-55",
                      selected.has(e.id) ? "border-primary" : "",
                    )}
                  >
                    <Checkbox
                      checked={selected.has(e.id)}
                      disabled={!ok}
                      onCheckedChange={() => toggle(e.id)}
                      className="size-5"
                    />
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-foreground">
                        {e.full_name}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {e.employee_code}
                        {ok
                          ? ""
                          : inFlight.has(e.id)
                            ? " · already being sent"
                            : " · cannot be recorded for this event now"}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          {pool.length > 200 ? (
            <p className="text-xs text-muted-foreground">
              Showing the first 200. Search to find other workers.
            </p>
          ) : null}
          {pool.length === 0 ? (
            <p className="text-sm text-muted-foreground">No workers match.</p>
          ) : null}
          <div className="attendance-action">
            <Button
              type="button"
              className="h-12 w-full text-base shadow-md"
              disabled={selected.size === 0 || !gate.ok}
              onClick={() => setStep(3)}
            >
              <Camera aria-hidden="true" /> Take photo · {selected.size}{" "}
              {selected.size === 1 ? "worker" : "workers"}
            </Button>
          </div>
        </div>
      ) : null}

      {step === 3 ? (
        <div className="grid gap-3">
          <h2 className="text-lg font-semibold">
            {mode === "individual" ? "Worker photo" : "Group photo"}
          </h2>
          <p className="text-sm text-muted-foreground">
            {mode === "individual"
              ? "Take a live photograph of the worker."
              : "Take one or more live photographs showing the whole group. The same photographs are attached to every selected worker."}{" "}
            They must be taken within {policy.photoWindowMin} minutes of submitting.
          </p>
          <CameraCapture
            kind={mode === "individual" ? "individual" : "group"}
            photos={photos}
            onAdd={(p) => setPhotos((cur) => [...cur, p])}
            onRemove={(id) =>
              setPhotos((cur) =>
                cur.filter((p) => {
                  if (p.id === id) URL.revokeObjectURL(p.url);
                  return p.id !== id;
                }),
              )
            }
          />
          <Button
            type="button"
            className="h-12 text-base"
            disabled={photos.length === 0 || !gate.ok}
            onClick={() => setStep(4)}
          >
            Confirm attendance <ArrowRight aria-hidden="true" />
          </Button>
        </div>
      ) : null}

      {step === 4 ? (
        <div className="grid gap-4">
          <h2 className="text-lg font-semibold">Ready to submit</h2>
          {gate.ok ? <LocationCard gate={gate} /> : null}
          <div className="border-y py-4 text-sm">
            <p className="font-medium text-foreground">
              {EVENT_LABELS[event]} · {selectedList.length}{" "}
              {selectedList.length === 1 ? "worker" : "workers"} · {photos.length}{" "}
              {photos.length === 1 ? "photograph" : "photographs"}
            </p>
            <p className="mt-1 text-muted-foreground">
              {groupLabel} · actual submission time will be saved.
            </p>
            <ul className="mt-3 grid max-h-56 gap-1 overflow-y-auto sm:grid-cols-2">
              {selectedList.map((e) => (
                <li key={e.id} className="truncate">
                  {e.full_name} <span className="text-muted-foreground">({e.employee_code})</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => setStep(2)}>
              <Users aria-hidden="true" /> Edit workers
            </Button>
            <Button type="button" variant="outline" onClick={() => setStep(3)}>
              <Camera aria-hidden="true" /> Edit photo
            </Button>
          </div>
          <ul className="grid grid-cols-4 gap-2">
            {photos.map((p, i) => (
              <li key={p.id} className="overflow-hidden rounded-md border">
                <img
                  src={p.url}
                  alt={`Photograph ${i + 1}`}
                  className="aspect-[4/3] w-full object-cover"
                />
              </li>
            ))}
          </ul>
          {!online ? (
            <p role="alert" className="text-sm font-medium text-destructive">
              Offline · this capture will be saved on this device as pending, not recorded.
              Reconnect soon: expired location or photographs require a new capture.
            </p>
          ) : null}
          <Button
            type="button"
            className="h-auto min-h-14 whitespace-normal px-3 py-3 text-base"
            disabled={!queue.ready || !gate.ok}
            onClick={() => void submit()}
          >
            <CheckCircle2 aria-hidden="true" />{" "}
            {gate.ok
              ? `${online ? "Submit attendance" : "Save pending capture"} · ${selected.size}`
              : "Location must be verified first"}
          </Button>
          <p className="text-center text-xs text-muted-foreground">
            Photographs upload in the background, so you can start the next group straight away.
          </p>
        </div>
      ) : null}
    </div>
  );
}

function SendingList({
  jobs,
  nameOf,
  onRetry,
  onDismiss,
}: {
  jobs: SubmitJob[];
  nameOf: (id: string) => string;
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
}) {
  return (
    <section aria-label="Submissions being sent" className="mt-3">
      <ul className="grid gap-2">
        {jobs.map((j) => (
          <li
            key={j.id}
            className={cn(
              "grid gap-2 rounded-lg border bg-card p-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center",
              j.status === "failed" ? "border-destructive/50" : "",
            )}
          >
            <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-3">
              {j.status === "sending" ? (
                <Loader2 className="mt-0.5 size-5 animate-spin text-primary" aria-hidden="true" />
              ) : j.status === "waiting" ? (
                <Clock className="mt-0.5 size-5 text-warning" aria-hidden="true" />
              ) : j.status === "done" ? (
                <CheckCircle2 className="mt-0.5 size-5 text-success" aria-hidden="true" />
              ) : (
                <TriangleAlert className="mt-0.5 size-5 text-destructive" aria-hidden="true" />
              )}
              <div className="min-w-0">
                <p className="truncate font-medium text-foreground">
                  {EVENT_LABELS[j.event]} · {j.label} · {j.employeeIds.length}{" "}
                  {j.employeeIds.length === 1 ? "worker" : "workers"}
                </p>
                <p
                  role={j.status === "failed" ? "alert" : "status"}
                  className={cn(
                    "text-xs leading-5",
                    j.status === "failed" ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {j.status === "waiting"
                    ? "Saved on this device · pending, not recorded. Waiting for connection and verification."
                    : j.status === "sending"
                      ? j.uploaded < j.photos.length
                        ? `Uploading photographs… ${j.uploaded} of ${j.photos.length} sent`
                        : "Recording attendance…"
                      : j.status === "failed"
                        ? `Not recorded. ${j.error ?? ""}`
                        : `${j.result?.recorded ?? 0} recorded · ${
                            j.result?.gps_verified ? "location verified" : "location not verified"
                          }`}
                </p>
                {j.result && j.result.skipped.length > 0 ? (
                  <div className="mt-1 text-xs leading-5 text-muted-foreground">
                    <p className="font-medium text-foreground">
                      {j.result.skipped.length} not recorded
                    </p>
                    {j.result.skipped.map((x) => (
                      <p key={x.employee_id}>
                        {nameOf(x.employee_id)} — {x.reason}
                      </p>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
            {j.status !== "sending" ? (
              <div className="flex flex-wrap gap-2">
                {j.status === "failed" ? (
                  <Button type="button" className="h-11" onClick={() => onRetry(j.id)}>
                    Retry
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  onClick={() => onDismiss(j.id)}
                >
                  {j.status === "done" ? "Dismiss" : "Discard"}
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function LocationCard({ gate }: { gate: LocationGate }) {
  const checking = gate.state.status === "locating" || gate.state.status === "idle";
  const reading = gate.reading;
  return (
    <div
      role={gate.ok || checking ? undefined : "alert"}
      className={cn(
        "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-xl border bg-card p-4",
        gate.ok || checking ? "" : "border-destructive/35 bg-destructive/5",
      )}
    >
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
          <MapPin className="size-4 shrink-0 text-primary" aria-hidden="true" /> Location
          <Pill tone={gate.ok ? "good" : checking ? "neutral" : "bad"}>
            {gate.ok ? "Inside site" : checking ? "Checking…" : "Attendance blocked"}
          </Pill>
        </p>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          {gate.ok && reading
            ? `${Math.round(gate.check?.distance ?? 0)} m from the site centre · accurate to ${Math.round(reading.accuracy)} m · checked continuously`
            : gate.message}
        </p>
      </div>
      <Button
        type="button"
        variant="outline"
        className="h-11"
        disabled={gate.state.status === "locating"}
        aria-label="Check location again"
        title="Check location again"
        onClick={gate.locate}
      >
        <LocateFixed className="size-4" aria-hidden="true" />
        <span className={gate.ok ? "hidden sm:inline" : ""}>
          {gate.ok ? "Check again" : "Retry"}
        </span>
      </Button>
    </div>
  );
}

function TodayBatches({
  site,
  teams,
  isAdmin,
  userId,
}: {
  site: Site;
  teams: Team[];
  isAdmin: boolean;
  userId: string | null;
}) {
  const { now } = useSiteOffice();
  const queryClient = useQueryClient();
  const batches = useQuery({
    queryKey: soKeys.batches(site.id, now.date, now.date),
    queryFn: () => fetchBatches(site.id, now.date, now.date),
    refetchInterval: 30000,
  });
  const staff = useStaff();
  const [viewing, setViewing] = useState<Batch | null>(null);
  const decide = async (b: Batch, approve: boolean) => {
    const { error } = await supabase.rpc("review_exception", {
      _batch_id: b.id,
      _approve: approve,
    });
    if (error)
      return void toast.error("The decision was not saved.", { description: friendlyError(error) });
    toast.success(approve ? "Exception approved." : "Exception rejected.");
    await refreshAttendance(queryClient);
  };
  if (!batches.data || batches.data.length === 0) return null;
  const who = (id: string) => staff.data?.find((s) => s.user_id === id)?.full_name ?? "A manager";
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold">Submitted today</h2>
      <ul className="grid gap-2">
        {batches.data.map((b) => (
          <li
            key={b.id}
            className="grid gap-2 rounded-lg border bg-card p-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
          >
            <div className="min-w-0">
              <p className="truncate font-medium text-foreground">
                {EVENT_LABELS[b.event as EventType]} ·{" "}
                {b.team_id
                  ? (teams.find((t) => t.id === b.team_id)?.name ?? "Team")
                  : MODE_TEXT[b.mode as Mode]}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {formatInstant(b.submitted_at)} · {who(b.submitted_by)}
                {b.exception_status
                  ? ` · exception ${b.exception_status}: ${b.exception_reason ?? ""}`
                  : ""}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {b.exception_status === "pending" && isAdmin && b.submitted_by !== userId ? (
                <>
                  <Button type="button" className="h-10" onClick={() => void decide(b, true)}>
                    Approve
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-10"
                    onClick={() => void decide(b, false)}
                  >
                    Reject
                  </Button>
                </>
              ) : null}
              {b.mode === "qr" ? null : (
                <Button
                  type="button"
                  variant="outline"
                  className="h-10"
                  onClick={() => setViewing(b)}
                >
                  <ImageIcon className="size-4" aria-hidden="true" /> Photographs
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {viewing ? <PhotoDialog batch={viewing} onClose={() => setViewing(null)} /> : null}
    </section>
  );
}

function PhotoDialog({ batch, onClose }: { batch: Batch; onClose: () => void }) {
  const photos = useQuery({
    queryKey: ["site-office", "photos", batch.id],
    queryFn: async () => {
      const rows = unwrap(
        await supabase
          .from("attendance_photos")
          .select("*")
          .eq("batch_id", batch.id)
          .order("created_at"),
      );
      return Promise.all(
        rows.map(async (p) => {
          if (p.deleted_at) return { id: p.id, url: null, removed: true };
          const { data } = await supabase.storage
            .from("attendance-photos")
            .createSignedUrl(p.storage_path, 300);
          return { id: p.id, url: data?.signedUrl ?? null, removed: false };
        }),
      );
    },
  });
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Attendance photographs</DialogTitle>
          <DialogDescription>
            Shared evidence for every worker in this submission. Links expire after five minutes.
          </DialogDescription>
        </DialogHeader>
        {photos.isPending ? (
          <PanelLoading />
        ) : photos.isError ? (
          <PanelError onRetry={() => void photos.refetch()} />
        ) : (
          <div className="grid gap-3">
            {photos.data.map((p) =>
              p.url ? (
                <img
                  key={p.id}
                  src={p.url}
                  alt="Attendance group"
                  className="w-full rounded-md border"
                />
              ) : (
                <p
                  key={p.id}
                  className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground"
                >
                  {p.removed
                    ? "This photograph was removed according to the photo retention policy. The attendance record is unchanged."
                    : "This photograph is not available right now."}
                </p>
              ),
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
