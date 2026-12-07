import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  CheckCircle2,
  ChevronLeft,
  Clock,
  Image as ImageIcon,
  Loader2,
  LocateFixed,
  MapPin,
  Search,
  ShieldAlert,
  TriangleAlert,
} from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { CameraCapture, type CapturedPhoto } from "@/components/site-office/camera-capture";
import { useSiteOffice } from "@/components/site-office/context";
import { useEmployees, useStaff, useTeams } from "@/components/site-office/queries";
import { useSubmitQueue, type SubmitJob } from "@/components/site-office/submit-queue";
import { Empty, Field, PageTitle, Pill, inputClass } from "@/components/site-office/ui";
import { WithSite } from "@/components/site-office/ui";
import { useGps, type GpsReading } from "@/components/site-office/use-gps";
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
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import {
  EVENTS,
  EVENT_LABELS,
  NO_EVENTS,
  eligibleFor,
  formatClock,
  formatDate,
  formatInstant,
  opensAt,
  resolvePolicy,
  sessionInfo,
  type DayEvents,
  type EventType,
} from "@/lib/attendance-rules";
import { checkBoundary } from "@/lib/geo";
import {
  fetchBatches,
  fetchDays,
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

export const Route = createFileRoute("/_authenticated/site-office/attendance")({
  head: () => ({
    meta: [
      { title: "Take attendance — SIMEX Attendance System" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: () => <WithSite>{(site) => <AttendanceView key={site.id} site={site} />}</WithSite>,
});

type Mode = "team" | "custom" | "individual";
const MODE_TEXT: Record<Mode, string> = {
  team: "Team",
  custom: "Custom group",
  individual: "Individual",
};
const GPS_FRESH_MS = 3 * 60 * 1000;

function AttendanceView({ site }: { site: Site }) {
  const { now, online, isAdmin, access } = useSiteOffice();
  const queue = useSubmitQueue();
  const policy = useMemo(() => resolvePolicy(site.policy), [site.policy]);
  const employees = useEmployees(site.id);
  const teams = useTeams(site.id);
  const days = useQuery({
    queryKey: soKeys.days(site.id, now.date, now.date),
    queryFn: () => fetchDays(now.date, now.date, site.id),
    refetchInterval: 30000,
  });
  const gps = useGps();

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  // The session follows the clock. `override` is the manager's exceptional choice and
  // `locked` pins the event of a capture in progress so a session change cannot alter it.
  const session = useMemo(() => sessionInfo(now.minutes, policy), [now.minutes, policy]);
  const [override, setOverride] = useState<EventType | null>(null);
  const [locked, setLocked] = useState<EventType | null>(null);
  const [exceptional, setExceptional] = useState(false);
  const event = locked ?? override ?? session.event;
  const opening = opensAt(event, policy);
  const notOpen = opening !== null && now.minutes < opening;
  const [mode, setMode] = useState<Mode>("team");
  const [teamId, setTeamId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search).trim().toLowerCase();
  const [photos, setPhotos] = useState<CapturedPhoto[]>([]);
  const [reason, setReason] = useState("");
  const [clientRef, setClientRef] = useState(() => crypto.randomUUID());

  const today = useMemo(() => indexDays(days.data ?? []), [days.data]);
  const eventsOf = useCallback(
    (id: string): DayEvents => today.get(dayKey(id, now.date)) ?? NO_EVENTS,
    [today, now.date],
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
    for (const j of queue.jobs) {
      if (j.siteId !== site.id || j.date !== now.date || j.event !== event) continue;
      const skipped = new Set(j.result?.skipped.map((x) => x.employee_id) ?? []);
      for (const id of j.employeeIds) if (!skipped.has(id)) ids.add(id);
    }
    return ids;
  }, [queue.jobs, site.id, now.date, event]);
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

  const reading: GpsReading | null = gps.state.status === "ready" ? gps.state.reading : null;
  const boundary = reading
    ? checkBoundary(site, reading.latitude, reading.longitude, reading.accuracy)
    : null;
  const locate = gps.locate;
  useEffect(() => {
    locate();
  }, [locate]);

  // The photographs now belong to the background submission, which releases them when it is dismissed.
  const startOver = useCallback(() => {
    setPhotos([]);
    setSelected(new Set());
    setSearch("");
    setReason("");
    setLocked(null);
    setOverride(null);
    setExceptional(false);
    setTeamId(null);
    setClientRef(crypto.randomUUID());
    setStep(1);
  }, []);

  const begin = (ids: string[]) => {
    setLocked(event);
    setSelected(new Set(ids));
    setStep(2);
  };
  const chooseTeam = (t: Team) => {
    setTeamId(t.id);
    begin(active.filter((e) => e.team_id === t.id && canRecord(e)).map((e) => e.id));
  };
  const chooseMode = (m: Mode) => {
    setMode(m);
    setTeamId(null);
    if (m !== "team" && !notOpen) begin([]);
  };
  const back = () => {
    if (step === 2) {
      setLocked(null);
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
  const submit = () => {
    if (!reading || !boundary) return void toast.error("Check your location first.");
    if (Date.now() - reading.takenAt > GPS_FRESH_MS) {
      locate();
      return void toast.error(
        "Your location check is more than 3 minutes old. It is being refreshed — submit again in a moment.",
      );
    }
    if (!boundary.ok && reason.trim().length < 10)
      return void toast.error(
        "You are not verified inside the site. Explain why in at least 10 characters to request an exception.",
      );
    queue.enqueue({
      id: clientRef,
      siteId: site.id,
      date: now.date,
      teamId: mode === "team" ? teamId : null,
      mode,
      event,
      label: groupLabel,
      employeeIds: [...selected],
      latitude: reading.latitude,
      longitude: reading.longitude,
      accuracy: reading.accuracy,
      photos,
      exceptionReason: boundary.ok ? null : reason.trim(),
    });
    toast.message("Sending in the background. You can record the next group now.");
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
  const siteJobs = queue.jobs.filter((j) => j.siteId === site.id);
  return (
    <div className="mx-auto max-w-3xl">
      <PageTitle
        title="Take attendance"
        description={`${site.name} · ${formatDate(now.date)} · ${formatClock(now.minutes)} Bangladesh time`}
      />
      <LocationCard site={site} state={gps.state} boundary={boundary} onLocate={locate} />
      {siteJobs.length > 0 ? (
        <SendingList
          jobs={siteJobs}
          nameOf={nameOf}
          onRetry={queue.retry}
          onDismiss={queue.dismiss}
        />
      ) : null}
      <ol className="my-4 grid grid-cols-4 gap-1 text-center text-xs font-medium">
        {["Group", "Workers", "Photograph", "Review"].map((label, i) => (
          <li
            key={label}
            aria-current={step === i + 1 ? "step" : undefined}
            className={cn(
              "rounded-md border px-1 py-2",
              step === i + 1
                ? "border-primary bg-brand-soft text-primary"
                : "bg-card text-muted-foreground",
            )}
          >
            {label}
          </li>
        ))}
      </ol>
      {step > 1 ? (
        <div className="mb-3 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3">
          <button
            type="button"
            onClick={back}
            className="inline-flex h-11 items-center gap-1 text-sm font-medium text-primary"
          >
            <ChevronLeft className="size-4" aria-hidden="true" /> Back
          </button>
          <p className="min-w-0 truncate text-right text-sm font-medium text-foreground">
            {EVENT_LABELS[event]} · {groupLabel}
          </p>
        </div>
      ) : null}
      {step > 1 && event !== session.event && override === null ? (
        <p className="mb-3 rounded-md border bg-muted px-3 py-2 text-sm text-muted-foreground">
          The session has moved on to {EVENT_LABELS[session.event]}. This capture stays as{" "}
          {EVENT_LABELS[event]}, as it was when you started.
        </p>
      ) : null}

      {step === 1 ? (
        <div className="grid gap-5">
          <section aria-live="polite" className="rounded-lg border bg-card p-4">
            <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <Clock className="size-4 text-primary" aria-hidden="true" />
              {override ? "Exceptional recording" : "Current session · changes automatically"}
            </p>
            <p className="mt-1 text-2xl font-semibold tracking-tight text-foreground">
              {EVENT_LABELS[event]}
            </p>
            <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted-foreground">Working hours</dt>
                <dd className="font-medium text-foreground">{session.hours}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Next</dt>
                <dd className="font-medium text-foreground">
                  {session.next.label} at {formatClock(session.next.at)}
                  {session.next.tomorrow ? " tomorrow" : ""}
                </dd>
              </div>
            </dl>
            <p className="mt-3 text-sm leading-6 text-muted-foreground">
              {override
                ? `The current session is ${EVENT_LABELS[session.event]}. You are recording ${EVENT_LABELS[event]} as an exception; the real time is still saved.`
                : session.note}
            </p>
            {notOpen ? (
              <p className="mt-2 flex items-center gap-2 text-sm font-medium text-warning">
                <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
                {EVENT_LABELS[event]} opens at {formatClock(opening)}.
              </p>
            ) : null}
            <div className="mt-3 border-t pt-3">
              {exceptional || override ? (
                <Field
                  label="Record a different event"
                  htmlFor="exception-event"
                  hint="For early departures, missed checkouts and other exceptional situations only."
                >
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
                </Field>
              ) : (
                <button
                  type="button"
                  onClick={() => setExceptional(true)}
                  className="inline-flex min-h-11 items-center text-left text-sm font-medium text-primary underline-offset-4 hover:underline"
                >
                  Early departure or missed checkout?
                </button>
              )}
            </div>
          </section>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Who are you recording?</legend>
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(MODE_TEXT) as Mode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={mode === m}
                  disabled={notOpen && m !== "team"}
                  onClick={() => chooseMode(m)}
                  className={cn(
                    "min-h-12 rounded-md border px-2 text-sm font-medium disabled:opacity-60",
                    mode === m
                      ? "border-primary bg-brand-soft text-primary"
                      : "bg-card text-foreground",
                  )}
                >
                  {MODE_TEXT[m]}
                </button>
              ))}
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
              <ul className="grid gap-2 sm:grid-cols-2">
                {teamStats.map(({ team, members, waiting }) => (
                  <li key={team.id}>
                    <button
                      type="button"
                      disabled={waiting === 0 || notOpen}
                      onClick={() => chooseTeam(team)}
                      className="grid min-h-16 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg border bg-card px-4 text-left transition-colors hover:border-primary disabled:opacity-60 disabled:hover:border-border"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-foreground">
                          {team.name}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {members} workers
                        </span>
                      </span>
                      <Pill tone={waiting === 0 ? "good" : "warn"}>
                        {waiting === 0 ? "Nothing to record" : `${waiting} to record`}
                      </Pill>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : null}
          <TodayBatches site={site} teams={teams.data} isAdmin={isAdmin} userId={access.userId} />
        </div>
      ) : null}

      {step === 2 ? (
        <div className="grid gap-3">
          <p className="text-sm text-muted-foreground">
            Tick only the workers who are physically here. Workers who cannot be recorded for this
            event are greyed out.
          </p>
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
          <div className="sticky bottom-20 lg:bottom-4">
            <Button
              type="button"
              className="h-12 w-full text-base shadow-md"
              disabled={selected.size === 0}
              onClick={() => setStep(3)}
            >
              Continue with {selected.size} {selected.size === 1 ? "worker" : "workers"}
            </Button>
          </div>
        </div>
      ) : null}

      {step === 3 ? (
        <div className="grid gap-3">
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
            disabled={photos.length === 0}
            onClick={() => setStep(4)}
          >
            Review
          </Button>
        </div>
      ) : null}

      {step === 4 ? (
        <div className="grid gap-4">
          <div className="rounded-lg border bg-card p-4 text-sm">
            <p className="font-medium text-foreground">
              {EVENT_LABELS[event]} · {selectedList.length}{" "}
              {selectedList.length === 1 ? "worker" : "workers"} · {photos.length}{" "}
              {photos.length === 1 ? "photograph" : "photographs"}
            </p>
            <p className="mt-1 text-muted-foreground">
              {groupLabel} · the time is set by the server when you submit.
            </p>
            <ul className="mt-3 grid max-h-56 gap-1 overflow-y-auto sm:grid-cols-2">
              {selectedList.map((e) => (
                <li key={e.id} className="truncate">
                  {e.full_name} <span className="text-muted-foreground">({e.employee_code})</span>
                </li>
              ))}
            </ul>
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
          {boundary && !boundary.ok ? (
            <div className="rounded-lg border border-warning/40 bg-warning/5 p-4">
              <p className="flex items-center gap-2 text-sm font-medium text-warning">
                <ShieldAlert className="size-4" aria-hidden="true" /> Your location is not verified
                inside this site
              </p>
              <Field
                label="Reason for an exception request"
                htmlFor="exception"
                hint="An Admin must approve this before the attendance counts. The request is recorded in the audit history."
                className="mt-3"
              >
                <Textarea
                  id="exception"
                  rows={3}
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </Field>
            </div>
          ) : null}
          {!online ? (
            <p role="alert" className="text-sm font-medium text-destructive">
              No internet connection. Attendance cannot be sent until you are back online; your
              selection and photographs are kept on this screen.
            </p>
          ) : null}
          <Button
            type="button"
            className="h-14 text-base"
            disabled={!online || !reading}
            onClick={submit}
          >
            {boundary?.ok ? "Submit attendance" : "Submit exception request"}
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
                  {j.status === "sending"
                    ? j.uploaded < j.photos.length
                      ? `Uploading photographs… ${j.uploaded} of ${j.photos.length} sent`
                      : "Recording attendance…"
                    : j.status === "failed"
                      ? `Not recorded. ${j.error ?? ""}`
                      : `${j.result?.recorded ?? 0} recorded · ${
                          j.result?.gps_verified
                            ? "location verified"
                            : "sent to an Admin for approval because the location was not verified"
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
                  <Button type="button" className="h-10" onClick={() => onRetry(j.id)}>
                    Retry
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  className="h-10"
                  onClick={() => onDismiss(j.id)}
                >
                  {j.status === "failed" ? "Discard" : "Dismiss"}
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function LocationCard({
  site,
  state,
  boundary,
  onLocate,
}: {
  site: Site;
  state: ReturnType<typeof useGps>["state"];
  boundary: ReturnType<typeof checkBoundary> | null;
  onLocate: () => void;
}) {
  const tone =
    state.status === "ready" && boundary?.ok
      ? "good"
      : state.status === "locating" || state.status === "idle"
        ? "neutral"
        : "bad";
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg border bg-card p-4">
      <div className="min-w-0">
        <p className="flex items-center gap-2 text-sm font-medium text-foreground">
          <MapPin className="size-4 shrink-0 text-primary" aria-hidden="true" /> Location
          <Pill tone={tone}>
            {state.status === "locating" || state.status === "idle"
              ? "Checking…"
              : state.status === "ready" && boundary?.ok
                ? "Inside site"
                : "Not verified"}
          </Pill>
        </p>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          {state.status === "error"
            ? state.message
            : state.status !== "ready" || !boundary
              ? "Finding your position. Keep the phone still under open sky."
              : !boundary.configured
                ? "This site has no location boundary yet. An Admin must set it under Sites before attendance can be recorded."
                : `${Math.round(boundary.distance ?? 0)} m from the site centre · accurate to ${Math.round(state.reading.accuracy)} m${boundary.inside ? "" : " · outside the boundary"}${boundary.accurate ? "" : ` · needs ${site.max_gps_accuracy_m} m or better`}`}
        </p>
      </div>
      <Button
        type="button"
        variant="outline"
        className="h-11"
        disabled={state.status === "locating"}
        onClick={onLocate}
      >
        <LocateFixed className="size-4" aria-hidden="true" />
        <span className="hidden sm:inline">Check again</span>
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
              <Button
                type="button"
                variant="outline"
                className="h-10"
                onClick={() => setViewing(b)}
              >
                <ImageIcon className="size-4" aria-hidden="true" /> Photographs
              </Button>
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
