import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ClipboardCheck, LocateFixed } from "lucide-react";
import { useMemo } from "react";

import { useDayBoard } from "@/components/site-office/use-day-board";
import { hasShiftActivity, matchesFilter, type DayFilter } from "@/lib/day-breakdown";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { useSiteOffice } from "@/components/site-office/context";
import { Empty, Notice, PageTitle, Pill, Stat, WithSite } from "@/components/site-office/ui";
import { useGps } from "@/components/site-office/use-gps";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  EVENT_KEY,
  EVENT_LABELS,
  formatClock,
  formatClockText,
  formatDuration,
  resolvePolicy,
  sessionInfo,
  toMinutes,
} from "@/lib/attendance-rules";
import { checkBoundary } from "@/lib/geo";
import { fetchBatches, fetchCorrections, fetchLeaves, type Site } from "@/lib/site-office";

export const Route = createFileRoute("/_authenticated/site-office/")({
  head: () => ({
    meta: [
      { title: "Site Office dashboard — SIMEX Attendance System" },
      {
        name: "description",
        content: "Current site workforce, attendance and pending decisions for SIMEX.",
      },
      { property: "og:title", content: "Site Office dashboard — SIMEX Attendance System" },
      {
        property: "og:description",
        content: "Current site workforce, attendance and pending decisions for SIMEX.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: () => <WithSite>{(site) => <Dashboard key={site.id} site={site} />}</WithSite>,
});

function Dashboard({ site }: { site: Site }) {
  const { now, online, isAdmin } = useSiteOffice();
  const policy = useMemo(() => resolvePolicy(site.policy), [site.policy]);
  const gps = useGps();
  const { board, isPending, isError, retry } = useDayBoard(site, now.date);
  // Decisions waiting for someone; read separately so the attendance numbers never wait for them.
  const waitingFor = useQuery({
    queryKey: ["site-office", "dashboard", site.id, now.date],
    refetchInterval: 60000,
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const [corrections, leaves, batches] = await Promise.all([
        fetchCorrections(site.id),
        fetchLeaves(site.id),
        fetchBatches(site.id, now.date, now.date),
      ]);
      return {
        corrections: corrections.filter((c) => c.status === "pending").length,
        leave: leaves.filter((l) => l.status === "pending").length,
        exceptions: batches.filter((b) => b.exception_status === "pending").length,
      };
    },
  });
  const session = useMemo(() => sessionInfo(now.minutes, policy), [now.minutes, policy]);
  const stats = useMemo(() => {
    if (!board) return null;
    const active = board.rows.filter((r) => r.e.status === "active");
    const n = (k: DayFilter) => active.filter((r) => matchesFilter(k, r.s, r.f)).length;
    const overtime = active.filter((r) => r.f.overtime > 0);
    const dayRows = active.filter(({ s }) => s.shiftType === "day");
    const nightRows = board.rows.filter(({ s }) => hasShiftActivity(s, "night"));
    const waiting = dayRows.filter(({ f }) => f.waiting).length;
    return {
      active: active.length,
      present: n("present"),
      absent: n("absent"),
      unrecorded: n("pending"),
      late: n("late"),
      working: n("working"),
      onBreak: n("break"),
      early: n("early"),
      missing: n("missing"),
      onLeave: n("leave"),
      overtime: overtime.length,
      overtimeMinutes: overtime.reduce((sum, r) => sum + r.f.overtime, 0),
      overtimeRunning: overtime.filter((r) => r.f.overtimeRunning).length,
      waiting,
      nightWorkers: nightRows.length,
      nightOvertime: nightRows.reduce((sum, { f }) => sum + f.overtime, 0),
      done: dayRows.filter((r) => r.s.events[EVENT_KEY[session.event]] !== null).length,
    };
  }, [board, session.event]);

  if (isPending && !stats) return <PanelLoading />;
  if (isError || !stats) return <PanelError onRetry={retry} />;
  const reading = gps.state.status === "ready" ? gps.state.reading : null;
  const boundary = reading
    ? checkBoundary(site, reading.latitude, reading.longitude, reading.accuracy)
    : null;
  const pendingCorrections = waitingFor.data?.corrections ?? 0;
  const pendingLeave = waitingFor.data?.leave ?? 0;
  const pendingExceptions = waitingFor.data?.exceptions ?? 0;
  const total = stats.done + stats.waiting;
  const afterHours = now.minutes >= toMinutes(policy.regularEnd);
  return (
    <div>
      <PageTitle
        title={site.name}
        description={`${new Date(`${now.date}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })} · ${formatClock(now.minutes)} Bangladesh time`}
      />
      {stats.nightWorkers > 0 && (
        <p className="mb-3 text-sm text-muted-foreground">
          <Link
            to="/site-office/day"
            search={{ shift: "night" }}
            className="font-medium text-foreground underline"
          >
            Night Shift
          </Link>
          {" · "}
          {stats.nightWorkers} workers recorded · {formatDuration(stats.nightOvertime)} overtime
        </p>
      )}
      <div className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">Day Shift session</p>
          <p className="text-lg font-semibold text-foreground">{EVENT_LABELS[session.event]}</p>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            Working hours {session.hours}. Next: {session.next.label} at{" "}
            {formatClock(session.next.at)}
            {session.next.tomorrow ? " tomorrow" : ""}.
          </p>
          <div className="mt-3 flex items-center gap-3">
            <Progress
              value={total === 0 ? 0 : Math.round((stats.done / total) * 100)}
              className="h-2"
              aria-label="Attendance completion"
            />
            <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
              {stats.done} of {total}
            </span>
          </div>
        </div>
        <Button asChild className="h-14 px-6 text-base">
          <Link to="/site-office/attendance">
            <ClipboardCheck className="size-5" aria-hidden="true" /> Take attendance
          </Link>
        </Button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        {!online && (
          <Notice tone="warn">You’re offline. Pending captures can sync when you reconnect.</Notice>
        )}
        <Pill
          tone={
            gps.state.status === "error" || (boundary && !boundary.ok)
              ? "bad"
              : boundary?.ok
                ? "good"
                : "neutral"
          }
        >
          {gps.state.status === "idle"
            ? "Location: not checked"
            : gps.state.status === "locating"
              ? "Location: checking…"
              : gps.state.status === "error"
                ? "Location: unavailable"
                : !boundary?.configured
                  ? "Location: site boundary not set"
                  : boundary.ok
                    ? `Location: inside site (±${Math.round(reading?.accuracy ?? 0)} m)`
                    : boundary.inside
                      ? "Location: reading not accurate enough"
                      : `Location: ${Math.round(boundary.distance ?? 0)} m away, outside site`}
        </Pill>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-9"
          disabled={gps.state.status === "locating"}
          onClick={gps.locate}
        >
          <LocateFixed className="size-4" aria-hidden="true" /> Check location
        </Button>
      </div>
      {gps.state.status === "error" ? (
        <p className="mt-2 text-sm text-destructive">{gps.state.message}</p>
      ) : null}

      {stats.active === 0 ? (
        <div className="mt-5">
          <Empty title="No workers at this site yet">
            <p>
              Add workers one at a time or import your list from Excel, then group them into teams.
            </p>
            <Button asChild className="h-11">
              <Link to="/site-office/employees">Add or import employees</Link>
            </Button>
          </Empty>
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
          {(
            [
              {
                filter: "all",
                label: "Active workers",
                value: stats.active,
                hint: stats.onLeave ? `${stats.onLeave} on leave` : "At this site",
                tone: "neutral",
              },
              {
                filter: "present",
                label: "Present today",
                value: stats.present,
                hint: "Arrival times",
                tone: "good",
              },
              {
                filter: "absent",
                label: "Absent",
                value: afterHours ? stats.absent : "—",
                hint: afterHours ? "No attendance today" : "Counted after regular hours",
                tone: afterHours && stats.absent > 0 ? "bad" : "neutral",
              },
              {
                filter: "pending",
                label: "Not recorded",
                value: stats.unrecorded,
                hint: "Attendance still to be taken",
                tone: "neutral",
              },
              {
                filter: "late",
                label: "Late arrivals",
                value: stats.late,
                hint: "Arrival time and minutes late",
                tone: stats.late > 0 ? "warn" : "neutral",
              },
              {
                filter: "working",
                label: "Working now",
                value: stats.working,
                hint: "Checked in, not checked out",
                tone: "neutral",
              },
              {
                filter: "break",
                label: "On break",
                value: stats.onBreak,
                hint: "Checked out for the break",
                tone: "neutral",
              },
              {
                filter: "overtime",
                label: "Overtime",
                value: stats.overtime,
                hint:
                  stats.overtime > 0
                    ? `${formatDuration(stats.overtimeMinutes)} in total · ${stats.overtimeRunning} still working`
                    : `Starts after ${formatClockText(policy.overtimeThreshold)}`,
                tone: "neutral",
              },
              {
                filter: "waiting",
                label: "Waiting for this session",
                value: stats.waiting,
                hint: EVENT_LABELS[session.event],
                tone: stats.waiting > 0 ? "warn" : "good",
              },
              {
                filter: "early",
                label: "Left early",
                value: stats.early,
                hint: "Departure time and minutes early",
                tone: stats.early > 0 ? "warn" : "neutral",
              },
              {
                filter: "missing",
                label: "Missing check-in or checkout",
                value: stats.missing,
                hint: "Needs a correction",
                tone: stats.missing > 0 ? "bad" : "neutral",
              },
            ] as const
          ).map((c) => (
            <Link
              key={c.filter}
              to="/site-office/day"
              search={c.filter === "all" ? {} : { status: c.filter }}
              aria-label={`${c.label}: ${c.value}. View the list`}
              className="rounded-lg outline-hidden focus-visible:ring-3 focus-visible:ring-ring/40"
            >
              <Stat label={c.label} value={c.value} hint={c.hint} tone={c.tone} interactive />
            </Link>
          ))}
        </div>
      )}

      <h2 className="mb-2 mt-6 text-sm font-semibold">Needs attention</h2>
      <ul className="grid gap-2 text-sm">
        {(
          [
            [
              pendingCorrections,
              "correction requests waiting for a decision",
              "/site-office/corrections",
            ],
            [pendingLeave, "leave requests waiting for a decision", "/site-office/leave"],
            [
              pendingExceptions,
              "location exception requests waiting for an Admin",
              "/site-office/attendance",
            ],
            [
              site.latitude === null ? 1 : 0,
              isAdmin
                ? "site without a location boundary — set it under Sites"
                : "site without a location boundary — ask an Admin to set it",
              "/site-office/sites",
            ],
          ] as const
        )
          .filter(([n]) => n > 0)
          .map(([n, text, to]) => (
            <li key={text}>
              <Link
                to={to}
                className="flex min-h-12 items-center gap-3 rounded-lg border bg-card px-4 font-medium text-foreground"
              >
                <Pill tone="warn">{n}</Pill>
                <span className="min-w-0">{text}</span>
              </Link>
            </li>
          ))}
        {pendingCorrections + pendingLeave + pendingExceptions === 0 && site.latitude !== null ? (
          <li className="rounded-lg border border-dashed bg-card p-4 text-muted-foreground">
            Nothing is waiting for a decision.
          </li>
        ) : null}
      </ul>
    </div>
  );
}
