import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ClipboardCheck, LocateFixed } from "lucide-react";
import { useMemo } from "react";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { useSiteOffice } from "@/components/site-office/context";
import { Empty, PageTitle, Pill, Stat, WithSite } from "@/components/site-office/ui";
import { useGps } from "@/components/site-office/use-gps";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  EVENT_KEY,
  EVENT_LABELS,
  currentSession,
  eligibleFor,
  formatClock,
  isCheckedIn,
  isOnBreak,
  resolvePolicy,
  toMinutes,
} from "@/lib/attendance-rules";
import { checkBoundary } from "@/lib/geo";
import {
  fetchBatches,
  fetchCalendar,
  fetchCorrections,
  fetchDays,
  fetchEmployees,
  fetchLeaves,
  indexDays,
  soKeys,
  summarize,
  type Site,
} from "@/lib/site-office";

export const Route = createFileRoute("/_authenticated/site-office/")({
  head: () => ({
    meta: [
      { title: "Site Office dashboard — SIMEX Attendance System" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: () => <WithSite>{(site) => <Dashboard key={site.id} site={site} />}</WithSite>,
});

function Dashboard({ site }: { site: Site }) {
  const { now, online, isAdmin } = useSiteOffice();
  const policy = useMemo(() => resolvePolicy(site.policy), [site.policy]);
  const gps = useGps();
  const data = useQuery({
    queryKey: ["site-office", "dashboard", site.id, now.date],
    refetchInterval: 60000,
    queryFn: async () => {
      const [employees, days, cal, corrections, leaves, batches] = await Promise.all([
        fetchEmployees(site.id),
        fetchDays(now.date, now.date, site.id),
        fetchCalendar(site.id, now.date, now.date),
        fetchCorrections(site.id),
        fetchLeaves(site.id),
        fetchBatches(site.id, now.date, now.date),
      ]);
      return { employees, days: indexDays(days), cal, corrections, leaves, batches };
    },
  });
  const stats = useMemo(() => {
    if (!data.data) return null;
    const active = data.data.employees.filter((e) => e.status === "active");
    const session = currentSession(now.minutes, policy);
    const out = {
      active: active.length,
      present: 0,
      absent: 0,
      late: 0,
      checkedIn: 0,
      onBreak: 0,
      overtime: 0,
      waiting: 0,
      done: 0,
      onLeave: 0,
      session,
    };
    for (const e of active) {
      const s = summarize(e.id, site.id, now.date, data.data.days, data.data.cal, now);
      if (s.events.mi !== null || s.events.ai !== null) out.present++;
      if (s.status === "absent") out.absent++;
      if (s.status === "leave") out.onLeave++;
      if (s.lateMorning > 0 || s.lateAfternoon > 0) out.late++;
      if (isCheckedIn(s.events)) out.checkedIn++;
      if (isOnBreak(s.events)) out.onBreak++;
      if (isCheckedIn(s.events) && now.minutes > toMinutes(policy.overtimeThreshold))
        out.overtime++;
      if (s.events[EVENT_KEY[session]] !== null) out.done++;
      else if (
        eligibleFor(session, s.events) &&
        s.status !== "leave" &&
        s.status !== "holiday" &&
        s.status !== "rest_day"
      )
        out.waiting++;
    }
    return out;
  }, [data.data, now, policy, site.id]);

  if (data.isPending) return <PanelLoading />;
  if (data.isError || !stats) return <PanelError onRetry={() => void data.refetch()} />;
  const reading = gps.state.status === "ready" ? gps.state.reading : null;
  const boundary = reading
    ? checkBoundary(site, reading.latitude, reading.longitude, reading.accuracy)
    : null;
  const pendingCorrections = data.data.corrections.filter((c) => c.status === "pending").length;
  const pendingLeave = data.data.leaves.filter((l) => l.status === "pending").length;
  const pendingExceptions = data.data.batches.filter(
    (b) => b.exception_status === "pending",
  ).length;
  const total = stats.done + stats.waiting;
  const afterHours = now.minutes >= toMinutes(policy.regularEnd);
  return (
    <div>
      <PageTitle
        title={site.name}
        description={`${new Date(`${now.date}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })} · ${formatClock(now.minutes)} Bangladesh time`}
      />
      <div className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">Current session</p>
          <p className="text-lg font-semibold text-foreground">{EVENT_LABELS[stats.session]}</p>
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
        <Pill tone={online ? "good" : "bad"}>
          {online ? "Internet: connected" : "Internet: offline"}
        </Pill>
        <Pill tone={online ? "good" : "warn"}>
          {online ? "Everything is saved to the server" : "Attendance cannot be sent while offline"}
        </Pill>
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
          <Stat
            label="Active workers"
            value={stats.active}
            {...(stats.onLeave ? { hint: `${stats.onLeave} on leave` } : {})}
          />
          <Stat label="Present today" value={stats.present} tone="good" />
          <Stat
            label="Absent"
            value={afterHours ? stats.absent : "—"}
            hint={afterHours ? "No attendance today" : "Counted after regular hours"}
            tone={afterHours && stats.absent > 0 ? "bad" : "neutral"}
          />
          <Stat
            label="Late arrivals"
            value={stats.late}
            tone={stats.late > 0 ? "warn" : "neutral"}
          />
          <Stat label="Checked in now" value={stats.checkedIn} />
          <Stat label="On break" value={stats.onBreak} />
          <Stat
            label="Staying for overtime"
            value={stats.overtime}
            hint={`Still in after ${policy.overtimeThreshold}`}
          />
          <Stat
            label="Waiting for this session"
            value={stats.waiting}
            tone={stats.waiting > 0 ? "warn" : "good"}
          />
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
