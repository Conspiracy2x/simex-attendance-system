import { attendanceWorkbook } from "@/lib/monthly-workbooks";
import { downloadReportWorkbook, reportDuration, reportTotals } from "@/lib/report-workbook";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Download, Printer } from "lucide-react";
import { useDeferredValue, useMemo, useState } from "react";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { useSiteOffice } from "@/components/site-office/context";
import { useRange } from "@/components/site-office/use-range";
import { Empty, Field, PageTitle, WithSite, inputClass } from "@/components/site-office/ui";
import { Button } from "@/components/ui/button";
import {
  EVENT_LABELS,
  STATUS_CODE,
  STATUS_TEXT,
  datesBetween,
  formatClock,
  formatDuration,
  formatInstant,
  rulesForDate,
  type EventType,
} from "@/lib/attendance-rules";
import { dayFacts } from "@/lib/day-breakdown";
import { toCsv } from "@/lib/employee-import";
import {
  attendancePeople,
  dayKey,
  indexDays,
  fetchCalendar,
  fetchDays,
  fetchEmployees,
  downloadBlob,
  fetchBatches,
  fetchCorrections,
  fetchLeaves,
  fetchStaff,
  fetchTeams,
  monthRange,
  soKeys,
  summarize,
  type Site,
} from "@/lib/site-office";

export const Route = createFileRoute("/_authenticated/site-office/reports")({
  head: () => ({
    meta: [
      { title: "Reports — SIMEX Attendance System" },
      { name: "description", content: "Review and export SIMEX workforce attendance reports." },
      { property: "og:title", content: "Reports — SIMEX Attendance System" },
      {
        property: "og:description",
        content: "Review and export SIMEX workforce attendance reports.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: () => <WithSite>{(site) => <ReportsView key={site.id} site={site} />}</WithSite>,
});

const REPORTS = {
  detail: "Attendance by day",
  register: "Monthly attendance register",
  employee: "Summary by employee",
  team: "Summary by team",
  late: "Late arrivals",
  absent: "Absences",
  early: "Early departures",
  missing: "Missing attendance",
  hours: "Working hours",
  overtime: "Overtime",
  leave: "Leave",
  corrections: "Attendance corrections",
  managers: "Manager activity",
} as const;
type ReportId = keyof typeof REPORTS;
type Cell = string | number;
const shift = (date: string, daysBack: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - daysBack * 86400000).toISOString().slice(0, 10);

function ReportsView({ site }: { site: Site }) {
  const { now } = useSiteOffice();
  const [report, setReport] = useState<ReportId>("detail");
  const [from, setFrom] = useState(now.date);
  const [to, setTo] = useState(now.date);
  const [team, setTeam] = useState("");
  const [typed, setTyped] = useState("");
  const q = useDeferredValue(typed).trim().toLowerCase();
  // A period that is already over does not depend on the time of day, so it is worked out once.
  const minutes = to >= now.date ? now.minutes : 0;
  const clock = useMemo(
    () => ({ date: now.date, minutes, weekday: now.weekday }),
    [now.date, minutes, now.weekday],
  );
  const valid = from !== "" && to !== "" && from <= to && datesBetween(from, to).length <= 92;
  const data = useRange(site.id, valid ? from : now.date, valid ? to : now.date);
  const extra = useQuery({
    queryKey: ["site-office", "report-extra", site.id, from, to],
    enabled: valid,
    queryFn: async () => {
      const [teams, leaves, corrections, batches, staff] = await Promise.all([
        fetchTeams(site.id),
        fetchLeaves(site.id),
        fetchCorrections(site.id),
        fetchBatches(site.id, from, to),
        fetchStaff(),
      ]);
      return { teams, leaves, corrections, batches, staff };
    },
  });

  const table = useMemo<{ head: string[]; rows: Cell[][] } | null>(() => {
    if (!data.data || !extra.data || !valid) return null;
    const { employees, days, cal } = data.data;
    const { teams, leaves, corrections, batches, staff } = extra.data;
    const dates = datesBetween(from, to);
    const teamName = (id: string | null) =>
      id ? (teams.find((t) => t.id === id)?.name ?? "") : "";
    const people = employees.filter(
      (e) =>
        (e.status === "active" || dates.some((d) => days.has(`${e.id}|${d}`))) &&
        (team === "" || (team === "none" ? e.team_id === null : e.team_id === team)) &&
        (q === "" ||
          e.full_name.toLowerCase().includes(q) ||
          e.employee_code.toLowerCase().includes(q)),
    );
    const lines = people.flatMap((e) =>
      dates.flatMap((d) =>
        e.recordedOnly && !days.has(`${e.id}|${d}`)
          ? []
          : [{ d, e, s: summarize(e.id, site.id, d, days, cal, clock) }],
      ),
    );
    const base = (l: (typeof lines)[number]): Cell[] => [
      l.d,
      l.e.employee_code,
      l.e.full_name,
      teamName(l.e.team_id),
    ];
    const baseHead = ["Date", "Employee ID", "Name", "Team"];
    const source = (s: (typeof lines)[number]["s"]) =>
      ({
        manual: "Manual",
        excel: "Excel import",
        corrected: "Corrected",
        automated: "Automated",
        head_office: "Office entry",
        head_office_excel: "Office Excel",
      })[s.source ?? "automated"];
    switch (report) {
      case "detail":
        return {
          head: [
            ...baseHead.slice(0, 3),
            "Staff Type",
            "Designation",
            "Team",
            "Morning in",
            "Morning out",
            "Afternoon in",
            "Final out",
            "Status",
            "Late morning (min)",
            "Late afternoon (min)",
            "Left early (min)",
            "Break",
            "Worked",
            "Overtime",
            "Working now",
            "Missing",
            "Corrected",
            "Attendance source",
            "Remarks",
            "Overtime in progress",
          ],
          rows: lines
            .filter((l) => l.s.status !== "pending")
            .map((l) => {
              const f = dayFacts(
                l.s,
                rulesForDate(cal.versions, l.d).policy,
                l.d === clock.date ? clock.minutes : null,
              );
              return [
                ...base(l).slice(0, 3),
                l.e.staff_type ?? "",
                l.e.designation,
                teamName(l.e.team_id),
                formatClock(l.s.events.mi),
                formatClock(l.s.events.mo),
                formatClock(l.s.events.ai),
                formatClock(l.s.events.fo),
                STATUS_TEXT[l.s.status],
                l.s.lateMorning,
                l.s.lateAfternoon,
                l.s.earlyDeparture,
                l.s.breakMinutes ?? "",
                l.s.worked,
                f.overtime,
                f.working ? "Yes" : "",
                f.missing.map((m) => EVENT_LABELS[m]).join(", "),
                l.s.corrected ? "Yes" : "",
                l.s.source ? source(l.s) : "",
                l.s.remarks ?? "",
                f.overtimeRunning && f.overtime > 0 ? "Yes" : "",
              ];
            }),
        };
      case "late":
        return {
          head: [
            ...baseHead,
            "Morning in",
            "Late morning (min)",
            "Afternoon in",
            "Late afternoon (min)",
          ],
          rows: lines
            .filter((l) => l.s.lateMorning > 0 || l.s.lateAfternoon > 0)
            .map((l) => [
              ...base(l),
              formatClock(l.s.events.mi),
              l.s.lateMorning,
              formatClock(l.s.events.ai),
              l.s.lateAfternoon,
            ]),
        };
      case "absent":
        return { head: baseHead, rows: lines.filter((l) => l.s.status === "absent").map(base) };
      case "early":
        return {
          head: [...baseHead, "Checked out", "Early by (min)"],
          rows: lines
            .filter((l) => l.s.earlyDeparture > 0)
            .map((l) => [
              ...base(l),
              formatClock(l.s.events.fo ?? l.s.events.mo),
              l.s.earlyDeparture,
            ]),
        };
      case "missing":
        return {
          head: [...baseHead, "Missing"],
          rows: lines
            .filter((l) => l.s.missing.length > 0)
            .map((l) => [...base(l), l.s.missing.map((m) => EVENT_LABELS[m]).join(", ")]),
        };
      case "hours":
        return {
          head: [
            ...baseHead,
            "Worked (min)",
            "Regular (min)",
            "Additional (min)",
            "Overtime (min)",
            "Break (min)",
          ],
          rows: lines
            .filter((l) => l.s.worked > 0)
            .map((l) => [
              ...base(l),
              l.s.worked,
              l.s.regular,
              l.s.additional ?? Math.max(0, l.s.worked - l.s.regular - l.s.overtime),
              l.s.overtime,
              l.s.breakMinutes ?? "",
            ]),
        };
      case "overtime":
        return {
          head: [
            ...baseHead,
            "Final shift out",
            "Overtime start",
            "Overtime end",
            "Overtime (min)",
          ],
          rows: lines
            .filter((l) => l.s.overtime > 0)
            .map((l) => [
              ...base(l),
              formatClock(l.s.events.fo),
              formatClock(l.s.overtimeStart ?? null),
              formatClock(l.s.overtimeEnd ?? null),
              l.s.overtime,
            ]),
        };
      case "employee":
      case "team": {
        const groups = new Map<
          string,
          {
            label: Cell[];
            present: number;
            half: number;
            absent: number;
            leave: number;
            incomplete: number;
            late: number;
            worked: number;
            overtime: number;
          }
        >();
        for (const l of lines) {
          const key = report === "employee" ? l.e.id : (l.e.team_id ?? "none");
          const g = groups.get(key) ?? {
            label:
              report === "employee"
                ? [l.e.employee_code, l.e.full_name, teamName(l.e.team_id)]
                : [teamName(l.e.team_id) || "No team"],
            present: 0,
            half: 0,
            absent: 0,
            leave: 0,
            incomplete: 0,
            late: 0,
            worked: 0,
            overtime: 0,
          };
          if (l.s.status === "present") g.present++;
          if (l.s.status === "half_day") g.half++;
          if (l.s.status === "absent") g.absent++;
          if (l.s.status === "leave") g.leave++;
          if (l.s.status === "incomplete") g.incomplete++;
          if (l.s.lateMorning > 0 || l.s.lateAfternoon > 0) g.late++;
          g.worked += l.s.worked;
          g.overtime += l.s.overtime;
          groups.set(key, g);
        }
        return {
          head: [
            ...(report === "employee" ? ["Employee ID", "Name", "Team"] : ["Team"]),
            "Present days",
            "Half days",
            "Absent days",
            "Leave days",
            "Incomplete days",
            "Late arrivals",
            "Worked",
            "Overtime",
          ],
          rows: [...groups.values()].map((g) => [
            ...g.label,
            g.present,
            g.half,
            g.absent,
            g.leave,
            g.incomplete,
            g.late,
            g.worked,
            g.overtime,
          ]),
        };
      }
      case "register":
        return {
          head: [
            "Employee ID",
            "Name",
            "Designation",
            "Team",
            ...dates,
            "Present",
            "Half days",
            "Absent",
            "Leave",
            "Worked (min)",
            "Regular (min)",
            "Additional (min)",
            "Overtime (min)",
          ],
          rows: people.map((e) => {
            const register = dates.map((d) =>
              e.recordedOnly && !days.has(`${e.id}|${d}`)
                ? null
                : summarize(e.id, site.id, d, days, cal, clock),
            );
            const s = register.filter((day) => day !== null);
            const n = (x: string) => s.filter((v) => v.status === x).length;
            return [
              e.employee_code,
              e.full_name,
              e.designation,
              teamName(e.team_id),
              ...register.map((v) => (v ? STATUS_CODE[v.status] : "")),
              n("present"),
              n("half_day"),
              n("absent"),
              n("leave"),
              s.reduce((total, day) => total + day.worked, 0),
              s.reduce((total, day) => total + day.regular, 0),
              s.reduce(
                (total, day) =>
                  total + (day.additional ?? Math.max(0, day.worked - day.regular - day.overtime)),
                0,
              ),
              s.reduce((total, day) => total + day.overtime, 0),
            ];
          }),
        };
      case "leave":
        return {
          head: ["Employee ID", "Name", "Type", "From", "To", "Half day", "Status", "Reason"],
          rows: leaves
            .filter((l) => l.start_date <= to && l.end_date >= from)
            .map((l) => {
              const e = employees.find((x) => x.id === l.employee_id);
              return [
                e?.employee_code ?? "",
                e?.full_name ?? "",
                l.leave_type,
                l.start_date,
                l.end_date,
                l.half_day ? "Yes" : "",
                l.status,
                l.reason,
              ];
            }),
        };
      case "corrections":
        return {
          head: [
            "Date",
            "Employee ID",
            "Name",
            "Event",
            "Original",
            "Proposed",
            "Status",
            "Reason",
          ],
          rows: corrections
            .filter((c) => c.work_date >= from && c.work_date <= to)
            .map((c) => {
              const e = employees.find((x) => x.id === c.employee_id);
              const t = (v: string | null) => (v ? formatInstant(v) : "");
              return [
                c.work_date,
                e?.employee_code ?? "",
                e?.full_name ?? "",
                EVENT_LABELS[c.event as EventType],
                t(c.original_time),
                c.remove ? "Remove" : t(c.proposed_time),
                c.status,
                c.reason,
              ];
            }),
        };
      case "managers": {
        const by = new Map<string, { n: number; exceptions: number; last: string }>();
        for (const b of batches) {
          const g = by.get(b.submitted_by) ?? { n: 0, exceptions: 0, last: b.submitted_at };
          g.n++;
          if (b.exception_status) g.exceptions++;
          if (b.submitted_at > g.last) g.last = b.submitted_at;
          by.set(b.submitted_by, g);
        }
        return {
          head: ["Manager", "Submissions", "Location exceptions", "Last submission"],
          rows: [...by.entries()].map(([id, g]) => [
            staff.find((s) => s.user_id === id)?.full_name ?? "Unknown",
            g.n,
            g.exceptions,
            formatInstant(g.last, true),
          ]),
        };
      }
    }
  }, [data.data, extra.data, valid, report, from, to, site.id, clock, team, q]);

  const fileBase = `simex-${site.code}-${report}-${from}_${to}`.toLowerCase();
  const exportCsv = () => {
    if (!table) return;
    const rows = table.rows.map((row) =>
      row.map((value, index) => {
        if (
          typeof value === "number" &&
          /^(Break|Worked|Overtime)$/.test(table.head[index] ?? "")
        ) {
          return formatDuration(value);
        }
        return typeof value === "string" && /^\s*[=+@-]/.test(value) ? `'${value}` : value;
      }),
    );
    downloadBlob(
      new Blob([`\uFEFF${toCsv([table.head, ...rows])}`], { type: "text/csv" }),
      `${fileBase}.csv`,
    );
  };
  const exportXlsx = async () => {
    if (!table) return;
    await downloadReportWorkbook(`${fileBase}.xlsx`, {
      title: REPORTS[report],
      context: `${site.name} · ${from} to ${to}`,
      headers: table.head,
      rows: table.rows,
      sheet: "SIMEX Attendance",
      ...(table.rows.length && table.head.some(reportDuration)
        ? { totals: reportTotals(table.head, table.rows) }
        : {}),
    });
  };
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  async function downloadMonthlyAttendance() {
    if (exporting || !valid) return;
    const month = from.slice(0, 7);
    const range = monthRange(month);
    const last = range.to > now.date ? now.date : range.to;
    setExporting(true);
    setExportError("");
    try {
      const [staff, real, rules] = await Promise.all([
        fetchEmployees(site.id),
        fetchDays(range.from, last, site.id),
        fetchCalendar(site.id, range.from, last),
      ]);
      const days = indexDays(real);
      const dates = datesBetween(range.from, last);
      const people = attendancePeople(staff, real).filter(
        (worker) =>
          (!team || worker.team_id === (team === "none" ? null : team)) &&
          (!q || `${worker.full_name} ${worker.employee_code}`.toLowerCase().includes(q)) &&
          (worker.status === "active" || dates.some((date) => days.has(dayKey(worker.id, date)))),
      );
      await downloadReportWorkbook(
        `SIMEX_Attendance_${site.code}_${month}.xlsx`,
        attendanceWorkbook(
          site,
          month,
          now.date,
          people.map((worker) => ({
            code: worker.employee_code,
            name: worker.full_name,
            designation: worker.designation,
            team: extra.data?.teams.find((item) => item.id === worker.team_id)?.name ?? "",
            days: dates.flatMap((date) => {
              if (!days.has(dayKey(worker.id, date))) return [];
              const summary = summarize(worker.id, site.id, date, days, rules, clock);
              return [
                {
                  date,
                  status: summary.status,
                  regular: summary.regular,
                  additional:
                    summary.additional ??
                    Math.max(summary.worked - summary.overtime - summary.regular, 0),
                  overtime: summary.overtime,
                },
              ];
            }),
          })),
        ),
      );
    } catch (error) {
      setExportError(
        error instanceof Error ? error.message : "Could not prepare Attendance Excel.",
      );
    } finally {
      setExporting(false);
    }
  }
  const preset = (kind: "today" | "week" | "month") => {
    if (kind === "today") setFrom(now.date);
    else if (kind === "week") setFrom(shift(now.date, 6));
    else setFrom(monthRange(now.date.slice(0, 7)).from);
    setTo(now.date);
  };

  return (
    <div>
      <div className="print:hidden">
        <PageTitle
          title="Reports"
          description={`${site.name}. Reports only include the sites you are allowed to see and use approved corrections, leave and holidays.`}
        />
        <div className="mb-3 grid grid-cols-2 gap-3 rounded-lg border bg-card p-3 sm:p-4 lg:grid-cols-[minmax(0,1fr)_auto_auto]">
          <Field label="Report" htmlFor="rep-type" className="col-span-2 lg:col-span-1">
            <select
              id="rep-type"
              className={inputClass}
              value={report}
              onChange={(e) => setReport(e.target.value as ReportId)}
            >
              {(Object.keys(REPORTS) as ReportId[]).map((r) => (
                <option key={r} value={r}>
                  {REPORTS[r]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="From" htmlFor="rep-from">
            <input
              id="rep-from"
              type="date"
              className={inputClass}
              value={from}
              max={now.date}
              onChange={(e) => setFrom(e.target.value)}
            />
          </Field>
          <Field label="To" htmlFor="rep-to">
            <input
              id="rep-to"
              type="date"
              className={inputClass}
              value={to}
              max={now.date}
              onChange={(e) => setTo(e.target.value)}
            />
          </Field>
          <Field label="Team" htmlFor="rep-team" className="col-span-2 sm:col-span-1">
            <select
              id="rep-team"
              className={inputClass}
              value={team}
              onChange={(e) => setTeam(e.target.value)}
            >
              <option value="">All teams</option>
              {(extra.data?.teams ?? []).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
              <option value="none">No team</option>
            </select>
          </Field>
          <Field
            label="Search worker"
            htmlFor="rep-search"
            className="col-span-2 sm:col-span-1 lg:col-span-2"
          >
            <input
              id="rep-search"
              type="search"
              className={inputClass}
              placeholder="Name or employee ID"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => void downloadMonthlyAttendance()}
              disabled={exporting || !valid || from.slice(0, 7) !== to.slice(0, 7)}
            >
              {exporting ? "Preparing attendance…" : "Download Attendance Excel"}
            </Button>
            {exportError && (
              <p role="alert" className="text-sm text-destructive">
                {exportError}
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              className="h-10"
              onClick={() => preset("today")}
            >
              Today
            </Button>
            <Button type="button" variant="outline" className="h-10" onClick={() => preset("week")}>
              Last 7 days
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-10"
              onClick={() => preset("month")}
            >
              This month
            </Button>
            <span className="grow" />
            <Button
              type="button"
              variant="outline"
              className="h-10"
              disabled={!table}
              onClick={exportCsv}
            >
              <Download className="size-4" aria-hidden="true" /> CSV
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-10"
              disabled={!table}
              onClick={() => void exportXlsx()}
            >
              <Download className="size-4" aria-hidden="true" /> Excel
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-10"
              disabled={!table}
              onClick={() => window.print()}
            >
              <Printer className="size-4" aria-hidden="true" /> Print / PDF
            </Button>
          </div>
        </div>
      </div>
      {!valid ? (
        <Empty title="Choose a period of up to three months">
          <p>The first date must be on or before the last date.</p>
        </Empty>
      ) : data.isPending || extra.isPending ? (
        <PanelLoading />
      ) : data.isError || extra.isError || !table ? (
        <PanelError onRetry={() => void Promise.all([data.refetch(), extra.refetch()])} />
      ) : table.rows.length === 0 ? (
        <Empty title="Nothing to show for this period" />
      ) : (
        <>
          <p className="mb-2 text-sm font-medium text-foreground">
            {REPORTS[report]} · {site.name} · {from === to ? from : `${from} to ${to}`} ·{" "}
            {table.rows.length} rows
          </p>
          <div className="grid gap-2 xl:hidden print:hidden">
            {table.rows.slice(0, 500).map((row, index) => (
              <details key={index} className="rounded-lg border bg-card p-3 text-sm">
                <summary className="min-h-9 cursor-pointer font-medium">
                  {row
                    .slice(0, 3)
                    .filter((value) => value !== null && value !== "")
                    .join(" · ")}
                </summary>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 border-t pt-2">
                  {row.map((value, column) => (
                    <div key={column} className="min-w-0">
                      <dt className="text-xs text-muted-foreground">
                        {durationLabel(table.head[column])}
                      </dt>
                      <dd className="break-words tabular-nums">
                        {showCell(table.head[column], value)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </details>
            ))}
          </div>
          <div className="hidden overflow-x-auto rounded-lg border bg-card xl:block print:block print:overflow-visible print:border-0">
            <table className="w-full text-sm print:text-[9px]">
              <thead className="bg-muted text-left text-xs text-muted-foreground">
                <tr>
                  {table.head.map((h, i) => (
                    <th key={i} className="whitespace-nowrap px-2.5 py-2 font-medium">
                      {durationLabel(h)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.slice(0, 500).map((r, i) => (
                  <tr key={i} className="border-t">
                    {r.map((c, j) => (
                      <td key={j} className="whitespace-nowrap px-2.5 py-1.5 tabular-nums">
                        {showCell(table.head[j], c)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {table.rows.length > 500 ? (
            <p className="mt-2 text-xs text-muted-foreground print:hidden">
              Showing the first 500 rows. Export to CSV or Excel for all {table.rows.length}.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function durationLabel(label = "") {
  return label.replace(/\s*\(min\)$/i, "");
}
function showCell(label = "", value: Cell) {
  return typeof value === "number" && reportDuration(label)
    ? formatDuration(value)
    : (value ?? "—");
}
