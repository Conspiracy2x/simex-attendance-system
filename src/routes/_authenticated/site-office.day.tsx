import { createFileRoute } from "@tanstack/react-router";
import { ChevronRight, Search } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { useSiteOffice } from "@/components/site-office/context";
import { DayTimeline } from "@/components/site-office/day-timeline";
import { useTeams } from "@/components/site-office/queries";
import { Empty, Field, PageTitle, Pill, WithSite, inputClass } from "@/components/site-office/ui";
import { useDayBoard, type BoardRow } from "@/components/site-office/use-day-board";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  EVENT_LABELS,
  STATUS_TEXT,
  formatClock,
  formatDate,
  formatDuration,
  type DayStatus,
} from "@/lib/attendance-rules";
import {
  DAY_FILTERS,
  hasShiftActivity,
  isDayFilter,
  matchesFilter,
  type DayFilter,
} from "@/lib/day-breakdown";
import type { Site } from "@/lib/site-office";
import type { Tone } from "@/components/site-office/ui";

interface DaySearch {
  date?: string;
  status?: DayFilter;
  team?: string;
  q?: string;
  shift?: "day" | "night";
}
const text = (v: unknown) =>
  typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined;

export const Route = createFileRoute("/_authenticated/site-office/day")({
  validateSearch: (raw: Record<string, unknown>): DaySearch => {
    const out: DaySearch = {};
    const date = text(raw["date"]);
    const status = raw["status"];
    const team = text(raw["team"]);
    const q = text(raw["q"]);
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) out.date = date;
    if (isDayFilter(status) && status !== "all") out.status = status;
    if (team) out.team = team;
    if (raw["shift"] === "day" || raw["shift"] === "night") out.shift = raw["shift"];
    if (q) out.q = q.slice(0, 80);
    return out;
  },
  head: () => ({
    meta: [
      { title: "Daily attendance — SIMEX Attendance System" },
      { property: "og:title", content: "Daily attendance — SIMEX Attendance System" },
      {
        property: "og:description",
        content: "Who is present, late, absent or on overtime at the site.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "description", content: "Who is present, late, absent or on overtime at the site." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: () => <WithSite>{(site) => <DayView key={site.id} site={site} />}</WithSite>,
});

const STATUS_TONE: Record<DayStatus, Tone> = {
  present: "good",
  half_day: "warn",
  incomplete: "bad",
  in_progress: "brand",
  absent: "bad",
  pending: "neutral",
  leave: "neutral",
  holiday: "neutral",
  rest_day: "neutral",
};
const PAGE = 60;

function DayView({ site }: { site: Site }) {
  const { now } = useSiteOffice();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const date = search.date && search.date <= now.date ? search.date : now.date;
  const filter: DayFilter = search.status ?? "all";
  const team = search.team ?? "";
  const shift = search.shift ?? "";
  const update = (change: (next: DaySearch) => void) =>
    void navigate({
      to: ".",
      replace: true,
      search: (prev) => {
        const next: DaySearch = { ...prev };
        change(next);
        return next;
      },
    });

  // Typing stays instant; the list and the address bar follow a moment later.
  const [typed, setTyped] = useState(search.q ?? "");
  const q = useDeferredValue(typed).trim().toLowerCase();
  useEffect(() => {
    const t = setTimeout(
      () =>
        void navigate({
          to: ".",
          replace: true,
          search: (prev) => {
            const next: DaySearch = { ...prev };
            if (typed.trim()) next.q = typed.trim();
            else delete next.q;
            return next;
          },
        }),
      400,
    );
    return () => clearTimeout(t);
  }, [typed, navigate]);

  const teams = useTeams(site.id);
  const { board, isToday, isPending, isError, retry } = useDayBoard(site, date);
  const [limit, setLimit] = useState(PAGE);
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => setLimit(PAGE), [date, filter, team, q, shift]);

  const teamName = useMemo(() => {
    const names = new Map((teams.data ?? []).map((t) => [t.id, t.name]));
    return (id: string | null) => (id ? (names.get(id) ?? "") : "");
  }, [teams.data]);
  const scoped = useMemo(() => {
    if (!board) return [];
    return board.rows.filter(
      (r) =>
        (!shift || r.s.shiftType === shift) &&
        (team === "" || (team === "none" ? r.e.team_id === null : r.e.team_id === team)) &&
        (q === "" ||
          r.e.full_name.toLowerCase().includes(q) ||
          r.e.employee_code.toLowerCase().includes(q) ||
          (r.e.staff_type ?? "").toLowerCase().includes(q) ||
          r.e.designation.toLowerCase().includes(q)),
    );
  }, [board, team, q, shift]);
  const counts = useMemo(() => {
    const out = {} as Record<DayFilter, number>;
    for (const k of Object.keys(DAY_FILTERS) as DayFilter[])
      out[k] = scoped.filter((r) => matchesFilter(k, r.s, r.f)).length;
    return out;
  }, [scoped]);
  const rows = useMemo(
    () => scoped.filter((r) => matchesFilter(filter, r.s, r.f)),
    [scoped, filter],
  );
  const nightActive = board?.rows.some(({ s }) => hasShiftActivity(s, "night")) ?? false;
  const sections = [
    { label: "Day Shift", rows: rows.filter(({ s }) => s.shiftType === "day") },
    ...(nightActive
      ? [{ label: "Night Shift", rows: rows.filter(({ s }) => s.shiftType === "night") }]
      : []),
    {
      label: "Shift not recorded",
      rows: rows.filter(({ s }) => !s.shiftType || (!nightActive && s.shiftType === "night")),
    },
  ].filter((section) => section.rows.length > 0);
  const open = openId ? (board?.rows.find((r) => r.e.id === openId) ?? null) : null;
  const filters = (Object.keys(DAY_FILTERS) as DayFilter[]).filter(
    (k) => isToday || !["waiting", "working", "break", "pending"].includes(k),
  );

  return (
    <div>
      <PageTitle
        title="Daily attendance"
        description={`${site.name} · ${formatDate(date)}${isToday ? ` · ${formatClock(now.minutes)} Bangladesh time` : ""}. Choose a worker to see the full day with photographs.`}
      />
      <div className="mb-3 grid grid-cols-2 gap-3 rounded-lg border bg-card p-3 sm:p-4 lg:grid-cols-4">
        <Field label="Date" htmlFor="day-date">
          <input
            id="day-date"
            type="date"
            className={inputClass}
            value={date}
            max={now.date}
            onChange={(e) =>
              update((n) => {
                if (e.target.value && e.target.value !== now.date) n.date = e.target.value;
                else delete n.date;
              })
            }
          />
        </Field>
        <Field label="Team" htmlFor="day-team">
          <select
            id="day-team"
            className={inputClass}
            value={team}
            onChange={(e) =>
              update((n) => {
                if (e.target.value) n.team = e.target.value;
                else delete n.team;
              })
            }
          >
            <option value="">All teams</option>
            {(teams.data ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
            <option value="none">No team</option>
          </select>
        </Field>
        <Field label="Attendance status" htmlFor="day-status" className="col-span-2 sm:col-span-1">
          <select
            id="day-status"
            className={inputClass}
            value={filters.includes(filter) ? filter : "all"}
            onChange={(e) =>
              update((n) => {
                if (isDayFilter(e.target.value) && e.target.value !== "all")
                  n.status = e.target.value;
                else delete n.status;
              })
            }
          >
            {filters.map((k) => (
              <option key={k} value={k}>
                {DAY_FILTERS[k]} ({counts[k]})
              </option>
            ))}
          </select>
        </Field>
        <Field label="Shift" htmlFor="day-shift">
          <select
            id="day-shift"
            className={inputClass}
            value={shift}
            onChange={(event) =>
              update((next) => {
                const value = event.target.value;
                if (value === "day" || value === "night") next.shift = value;
                else delete next.shift;
              })
            }
          >
            <option value="">All Shifts</option>
            <option value="day">Day Shift</option>
            <option value="night">Night Shift</option>
          </select>
        </Field>
        <Field label="Search" htmlFor="day-search" className="col-span-2 sm:col-span-1">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-3.5 size-4 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              id="day-search"
              placeholder="Name or employee ID"
              className="h-11 bg-background pl-9"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </div>
        </Field>
      </div>

      {isPending && !board ? (
        <PanelLoading />
      ) : isError || !board ? (
        <PanelError onRetry={retry} />
      ) : (
        <>
          <p className="mb-2 text-sm text-muted-foreground" role="status">
            {rows.length} {rows.length === 1 ? "worker" : "workers"} · {DAY_FILTERS[filter]}
          </p>
          {rows.length === 0 ? (
            <Empty title="No workers match">
              <p>Change the date, team, status or search to see other workers.</p>
            </Empty>
          ) : (
            <div className="grid gap-4">
              {sections.map((section, index) => {
                const previous = sections
                  .slice(0, index)
                  .reduce((sum, item) => sum + item.rows.length, 0);
                const visible = section.rows.slice(0, Math.max(0, limit - previous));
                if (!visible.length) return null;
                const worked = section.rows.reduce((sum, { s }) => sum + s.worked, 0);
                const overtime = section.rows.reduce((sum, { f }) => sum + f.overtime, 0);
                const present = section.rows.filter(
                  ({ f, s }) => f.present || s.status === "present" || s.status === "half_day",
                ).length;
                return (
                  <section key={section.label}>
                    <h2 className="font-semibold">{section.label}</h2>
                    <p className="mb-2 text-sm text-muted-foreground">
                      {section.rows.length} workers · {present} present · {formatDuration(worked)}{" "}
                      worked · {formatDuration(overtime)} overtime
                    </p>
                    <ul className="grid gap-2 xl:grid-cols-2">
                      {visible.map((r) => (
                        <li key={r.e.id}>
                          <WorkerDay
                            row={r}
                            team={teamName(r.e.team_id)}
                            onOpen={() => setOpenId(r.e.id)}
                          />
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
          {rows.length > limit ? (
            <Button
              type="button"
              variant="outline"
              className="mt-3 h-12 w-full"
              onClick={() => setLimit((l) => l + PAGE)}
            >
              Show {Math.min(PAGE, rows.length - limit)} more ({rows.length - limit} not shown)
            </Button>
          ) : null}
        </>
      )}
      {open ? (
        <DayTimeline
          employee={open.e}
          date={date}
          teamName={teamName(open.e.team_id)}
          summary={open.s}
          facts={open.f}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </div>
  );
}

function WorkerDay({ row, team, onOpen }: { row: BoardRow; team: string; onOpen: () => void }) {
  const { e, s, f } = row;
  const times: [string, number | null][] = [
    ["Morning in", s.events.mi],
    ["Morning out", s.events.mo],
    ["Afternoon in", s.events.ai],
    ["Final out", s.events.fo],
  ];
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${e.full_name}, open the full day`}
      className="grid w-full gap-3 rounded-lg border bg-card p-4 text-left transition-colors hover:border-primary"
    >
      <span className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <span className="min-w-0">
          <span className="block truncate font-medium text-foreground">{e.full_name}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {[
              e.employee_code,
              e.staff_type,
              e.designation,
              s.shiftType === "night" ? "Night Shift" : s.shiftType === "day" ? "Day Shift" : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            {team ? ` · ${team}` : ""}
          </span>
        </span>
        <span className="flex items-center gap-1">
          <Pill tone={STATUS_TONE[s.status]}>{STATUS_TEXT[s.status]}</Pill>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </span>
      </span>
      <span className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-4">
        {times.map(([k, v]) => (
          <span key={k} className="min-w-0">
            <span className="block text-[11px] text-muted-foreground">{k}</span>
            <span className="block text-sm font-medium tabular-nums text-foreground">
              {formatClock(v)}
            </span>
          </span>
        ))}
      </span>
      <span className="flex flex-wrap gap-1.5">
        {s.source === "excel" && <Pill>Historical Excel import</Pill>}
        {f.working ? <Pill tone="brand">Working now</Pill> : null}
        {f.onBreak ? <Pill>On break</Pill> : null}
        {s.lateMorning > 0 ? (
          <Pill tone="warn">Late morning {formatDuration(s.lateMorning)}</Pill>
        ) : null}
        {s.lateAfternoon > 0 ? (
          <Pill tone="warn">Late afternoon {formatDuration(s.lateAfternoon)}</Pill>
        ) : null}
        {s.earlyDeparture > 0 ? (
          <Pill tone="warn">Left early {formatDuration(s.earlyDeparture)}</Pill>
        ) : null}
        {s.breakMinutes !== null ? <Pill>Break {formatDuration(s.breakMinutes)}</Pill> : null}
        {s.worked > 0 ? <Pill>Worked {formatDuration(s.worked)}</Pill> : null}
        {s.regularPayableMinutes ? (
          <Pill>Regular payable {formatDuration(s.regularPayableMinutes)}</Pill>
        ) : null}
        {s.actualWorkMinutes === null ? <Pill>Actual hours unavailable</Pill> : null}
        {f.overtime > 0 ? (
          <Pill tone="brand">
            Overtime {formatDuration(f.overtime)}
            {f.overtimeRunning ? " so far" : ""}
          </Pill>
        ) : null}
        {f.missing.map((m) => (
          <Pill key={m} tone="bad">
            Missing {EVENT_LABELS[m].toLowerCase()}
          </Pill>
        ))}
        {s.corrected ? <Pill>Corrected</Pill> : null}
      </span>
    </button>
  );
}
