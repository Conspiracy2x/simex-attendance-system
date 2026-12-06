import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  CheckCircle2,
  ChevronLeft,
  Image as ImageIcon,
  LocateFixed,
  MapPin,
  Search,
  ShieldAlert,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { CameraCapture, type CapturedPhoto } from "@/components/site-office/camera-capture";
import { useSiteOffice } from "@/components/site-office/context";
import { Empty, Field, PageTitle, Pill } from "@/components/site-office/ui";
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
  currentSession,
  eligibleFor,
  formatClock,
  resolvePolicy,
  type DayEvents,
  type EventType,
} from "@/lib/attendance-rules";
import { checkBoundary } from "@/lib/geo";
import {
  fetchBatches,
  fetchDays,
  fetchEmployees,
  fetchStaff,
  fetchTeams,
  friendlyError,
  indexDays,
  dayKey,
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
interface SubmitResult {
  recorded: number;
  skipped: { employee_id: string; reason: string }[];
  gps_verified: boolean;
}
type Upload = "waiting" | "sending" | "sent" | "failed";

function AttendanceView({ site }: { site: Site }) {
  const { now, online, isAdmin, access } = useSiteOffice();
  const queryClient = useQueryClient();
  const policy = useMemo(() => resolvePolicy(site.policy), [site.policy]);
  const employees = useQuery({
    queryKey: soKeys.employees(site.id),
    queryFn: () => fetchEmployees(site.id),
  });
  const teams = useQuery({ queryKey: soKeys.teams(site.id), queryFn: () => fetchTeams(site.id) });
  const days = useQuery({
    queryKey: soKeys.days(site.id, now.date, now.date),
    queryFn: () => fetchDays(now.date, now.date, site.id),
    refetchInterval: 30000,
  });
  const gps = useGps();

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [event, setEvent] = useState<EventType>(() => currentSession(now.minutes, policy));
  const [mode, setMode] = useState<Mode>("team");
  const [teamId, setTeamId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [photos, setPhotos] = useState<CapturedPhoto[]>([]);
  const [uploads, setUploads] = useState<Record<string, Upload>>({});
  const [reason, setReason] = useState("");
  const [clientRef, setClientRef] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SubmitResult | null>(null);

  const today = useMemo(() => indexDays(days.data ?? []), [days.data]);
  const eventsOf = useCallback(
    (id: string): DayEvents => today.get(dayKey(id, now.date)) ?? NO_EVENTS,
    [today, now.date],
  );
  const active = useMemo(
    () => (employees.data ?? []).filter((e) => e.status === "active"),
    [employees.data],
  );
  const canRecord = useCallback(
    (e: Employee) => eligibleFor(event, eventsOf(e.id)),
    [event, eventsOf],
  );
  const activeTeams = useMemo(
    () => (teams.data ?? []).filter((t) => t.status === "active"),
    [teams.data],
  );
  const teamStats = useMemo(
    () =>
      activeTeams.map((t) => {
        const members = active.filter((e) => e.team_id === t.id);
        return { team: t, members: members.length, waiting: members.filter(canRecord).length };
      }),
    [activeTeams, active, canRecord],
  );
  const pool = useMemo(() => {
    const base = mode === "team" ? active.filter((e) => e.team_id === teamId) : active;
    const q = search.trim().toLowerCase();
    return q
      ? base.filter(
          (e) =>
            e.full_name.toLowerCase().includes(q) ||
            e.employee_code.toLowerCase().includes(q) ||
            e.qr_token === search.trim(),
        )
      : base;
  }, [mode, active, teamId, search]);

  const reading: GpsReading | null = gps.state.status === "ready" ? gps.state.reading : null;
  const boundary = reading
    ? checkBoundary(site, reading.latitude, reading.longitude, reading.accuracy)
    : null;
  const locate = gps.locate;
  useEffect(() => {
    locate();
  }, [locate]);

  const startOver = useCallback(() => {
    photos.forEach((p) => URL.revokeObjectURL(p.url));
    setPhotos([]);
    setUploads({});
    setSelected(new Set());
    setSearch("");
    setReason("");
    setResult(null);
    setClientRef(crypto.randomUUID());
    setStep(1);
  }, [photos]);

  const chooseTeam = (t: Team) => {
    setTeamId(t.id);
    setSelected(new Set(active.filter((e) => e.team_id === t.id && canRecord(e)).map((e) => e.id)));
    setStep(2);
  };
  const chooseMode = (m: Mode) => {
    setMode(m);
    setTeamId(null);
    setSelected(new Set());
    if (m !== "team") setStep(2);
  };
  const toggle = (id: string) =>
    setSelected((cur) => {
      if (mode === "individual") return new Set(cur.has(id) ? [] : [id]);
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const submit = async () => {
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
    setBusy(true);
    const paths: string[] = [];
    for (const [i, p] of photos.entries()) {
      const path = `${site.id}/${now.date}/${clientRef}/${i + 1}-${p.id.slice(0, 8)}.${p.extension}`;
      paths.push(path);
      if (uploads[p.id] === "sent") continue;
      setUploads((u) => ({ ...u, [p.id]: "sending" }));
      let sent = false;
      for (let attempt = 0; attempt < 3 && !sent; attempt++) {
        const { error } = await supabase.storage
          .from("attendance-photos")
          .upload(path, p.blob, { contentType: p.blob.type, upsert: false });
        sent = !error || /exists|duplicate/i.test(error.message);
        if (!sent) await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      }
      setUploads((u) => ({ ...u, [p.id]: sent ? "sent" : "failed" }));
      if (!sent) {
        setBusy(false);
        return void toast.error("A photograph could not be uploaded.", {
          description:
            "Check your connection and press Submit again. Photographs already sent are not sent twice.",
        });
      }
    }
    const { data, error } = await supabase.rpc("submit_attendance", {
      _client_ref: clientRef,
      _site_id: site.id,
      _team_id: (mode === "team" ? teamId : null) as string,
      _mode: mode,
      _event: event,
      _employee_ids: [...selected],
      _lat: reading.latitude,
      _lng: reading.longitude,
      _accuracy: reading.accuracy,
      _photo_paths: paths,
      ...(boundary.ok ? {} : { _exception_reason: reason.trim() }),
    });
    setBusy(false);
    if (error)
      return void toast.error("Attendance was not recorded.", {
        description: friendlyError(error),
      });
    const r = data as unknown as SubmitResult;
    setResult({
      recorded: r.recorded,
      skipped: Array.isArray(r.skipped) ? r.skipped : [],
      gps_verified: r.gps_verified,
    });
    await queryClient.invalidateQueries({ queryKey: soKeys.all });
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
  if (result) {
    const next =
      mode === "team" ? teamStats.find((t) => t.waiting > 0 && t.team.id !== teamId) : undefined;
    return (
      <div className="mx-auto max-w-xl rounded-lg border bg-card p-6 text-center">
        <CheckCircle2 className="mx-auto size-12 text-success" aria-hidden="true" />
        <h1 className="mt-3 text-xl font-semibold">
          {result.recorded} {result.recorded === 1 ? "worker" : "workers"} recorded
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {EVENT_LABELS[event]} ·{" "}
          {result.gps_verified
            ? "location verified"
            : "sent to an Admin for approval because the location was not verified"}
        </p>
        {result.skipped.length > 0 ? (
          <div className="mt-4 rounded-md border bg-muted p-3 text-left text-sm">
            <p className="font-medium text-foreground">{result.skipped.length} not recorded</p>
            {result.skipped.map((s) => (
              <p key={s.employee_id} className="text-muted-foreground">
                {nameOf(s.employee_id)} — {s.reason}
              </p>
            ))}
          </div>
        ) : null}
        <div className="mt-5 grid gap-2">
          {next ? (
            <Button
              type="button"
              className="h-12 text-base"
              onClick={() => {
                const t = next.team;
                startOver();
                chooseTeam(t);
              }}
            >
              Next team: {next.team.name} ({next.waiting} waiting)
            </Button>
          ) : null}
          <Button
            type="button"
            variant={next ? "outline" : "default"}
            className="h-12"
            onClick={startOver}
          >
            Take more attendance
          </Button>
        </div>
      </div>
    );
  }

  const selectedList = active.filter((e) => selected.has(e.id));
  return (
    <div className="mx-auto max-w-3xl">
      <PageTitle
        title="Take attendance"
        description={`${site.name} · ${now.date} · ${formatClock(now.minutes)} Bangladesh time`}
      />
      <LocationCard site={site} state={gps.state} boundary={boundary} onLocate={locate} />
      <ol className="my-4 grid grid-cols-4 gap-1 text-center text-xs font-medium">
        {["Event & team", "Workers", "Photograph", "Review"].map((label, i) => (
          <li
            key={label}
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
        <button
          type="button"
          onClick={() => setStep((s) => (s === 2 ? 1 : s === 3 ? 2 : 3))}
          className="mb-3 inline-flex h-10 items-center gap-1 text-sm font-medium text-primary"
        >
          <ChevronLeft className="size-4" aria-hidden="true" /> Back
        </button>
      ) : null}

      {step === 1 ? (
        <div className="grid gap-5">
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Attendance event</legend>
            <div className="grid grid-cols-2 gap-2">
              {EVENTS.map((ev) => (
                <button
                  key={ev}
                  type="button"
                  aria-pressed={event === ev}
                  onClick={() => setEvent(ev)}
                  className={cn(
                    "min-h-12 rounded-md border px-3 text-sm font-medium",
                    event === ev
                      ? "border-primary bg-brand-soft text-primary"
                      : "bg-card text-foreground",
                  )}
                >
                  {EVENT_LABELS[ev]}
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Who are you recording?</legend>
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(MODE_TEXT) as Mode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={mode === m}
                  onClick={() => chooseMode(m)}
                  className={cn(
                    "min-h-12 rounded-md border px-2 text-sm font-medium",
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
              <ul className="grid gap-2">
                {teamStats.map(({ team, members, waiting }) => (
                  <li key={team.id}>
                    <button
                      type="button"
                      disabled={waiting === 0}
                      onClick={() => chooseTeam(team)}
                      className="grid min-h-14 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg border bg-card px-4 text-left disabled:opacity-60"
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
            {EVENT_LABELS[event]} ·{" "}
            {mode === "team"
              ? (activeTeams.find((t) => t.id === teamId)?.name ?? "Team")
              : MODE_TEXT[mode]}
            . Tick only the workers who are physically here. Workers who cannot be recorded for this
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
                className="h-10"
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
                className="h-10"
                onClick={() => setSelected(new Set())}
              >
                Clear
              </Button>
            </div>
          ) : null}
          <ul className="grid gap-2">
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
                        {ok ? "" : " · cannot be recorded for this event now"}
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
              {mode === "team"
                ? (activeTeams.find((t) => t.id === teamId)?.name ?? "")
                : MODE_TEXT[mode]}{" "}
              · the time is set by the server when you submit.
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
                {uploads[p.id] ? (
                  <p
                    className={cn(
                      "px-1 py-0.5 text-center text-[11px]",
                      uploads[p.id] === "failed" ? "text-destructive" : "text-muted-foreground",
                    )}
                  >
                    {uploads[p.id] === "sent"
                      ? "Uploaded"
                      : uploads[p.id] === "failed"
                        ? "Failed — retry"
                        : "Uploading…"}
                  </p>
                ) : null}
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
            disabled={busy || !online || !reading}
            onClick={() => void submit()}
          >
            {busy ? "Submitting…" : boundary?.ok ? "Submit attendance" : "Submit exception request"}
          </Button>
        </div>
      ) : null}
    </div>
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
  const staff = useQuery({ queryKey: soKeys.staff, queryFn: fetchStaff });
  const [viewing, setViewing] = useState<Batch | null>(null);
  const decide = async (b: Batch, approve: boolean) => {
    const { error } = await supabase.rpc("review_exception", {
      _batch_id: b.id,
      _approve: approve,
    });
    if (error)
      return void toast.error("The decision was not saved.", { description: friendlyError(error) });
    toast.success(approve ? "Exception approved." : "Exception rejected.");
    await queryClient.invalidateQueries({ queryKey: soKeys.all });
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
                {new Date(b.submitted_at).toLocaleTimeString("en-GB", {
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: "Asia/Dhaka",
                })}{" "}
                · {who(b.submitted_by)}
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
