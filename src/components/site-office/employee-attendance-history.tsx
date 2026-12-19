import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { Button } from "@/components/ui/button";
import {
  datesBetween,
  formatShiftClock,
  SHIFT_LABELS,
  formatDate,
  formatDuration,
  STATUS_TEXT,
} from "@/lib/attendance-rules";
import { officeSchedule, officeStatus, type OfficeStatus } from "@/lib/head-office";
import { downloadReportWorkbook } from "@/lib/report-workbook";
import { fetchReviewedDays } from "@/lib/reviewed-attendance";
import {
  fetchCalendar,
  fetchDays,
  indexDays,
  monthRange,
  summarize,
  type Employee,
  type Site,
} from "@/lib/site-office";
import { useSiteOffice } from "./context";
import { Field, inputClass } from "./ui";

const sources: Record<string, string> = {
  manual: "Manual entry",
  excel: "Excel import",
  automated: "Live attendance",
  corrected: "Approved correction",
  head_office: "Office entry",
  head_office_excel: "Excel import",
};

interface AttendanceEntry {
  date: string;
  status: string;
  source: string;
  shiftType?: "day" | "night" | undefined;
  regular: number;
  regularPayableMinutes?: number;
  actualWorkMinutes?: number | null;
  additional: number;
  overtime: number;
  late: number;
  early: number;
  breakMinutes: number | null;
  first: number | null;
  last: number | null;
  events: [string, number | null][];
  remarks: string | undefined;
}

export function EmployeeAttendanceHistory({ employee, site }: { employee: Employee; site: Site }) {
  const { now } = useSiteOffice();
  const [month, setMonth] = useState(now.date.slice(0, 7));
  const { from, to } = monthRange(month);
  const through = to < now.date ? to : now.date;
  const since =
    employee.joining_date && employee.joining_date > from ? employee.joining_date : from;
  const rangeAvailable = since <= through;
  const history = useQuery({
    queryKey: ["site-office", "employee-attendance", site.id, employee.id, from, through],
    enabled: !!month && rangeAvailable,
    queryFn: async () =>
      site.department === "head_office"
        ? {
            office: await Promise.all([
              fetchReviewedDays(site.id, since, through, employee.id),
              fetchCalendar(site.id, since, through),
            ]),
          }
        : {
            site: await Promise.all([
              fetchDays(since, through, site.id, employee.id),
              fetchCalendar(site.id, since, through),
            ]),
          },
  });

  const rows: AttendanceEntry[] = [];
  if (history.data?.office) {
    const [days, calendar] = history.data.office;
    const recorded = new Map(days.map((day) => [day.date, day]));
    for (const date of datesBetween(since, through)) {
      const row = recorded.get(date);
      const office = row?.office;
      let status = "Not recorded";
      if (office && row) status = officeStatus({ status: row.status as OfficeStatus, office });
      else if (
        calendar.holidays.some((holiday) => holiday.site_id === site.id && holiday.day === date)
      )
        status = "Holiday";
      else if (
        calendar.leaves.some(
          (leave) =>
            leave.employee_id === employee.id &&
            leave.start_date <= date &&
            leave.end_date >= date &&
            !leave.half_day,
        )
      )
        status = "On approved leave";
      else {
        const schedule = officeSchedule(calendar.versions, date);
        if (schedule && !schedule.days.includes(new Date(`${date}T00:00:00Z`).getUTCDay()))
          status = "Rest day";
      }
      rows.push({
        date,
        status,
        source: sources[row?.source ?? ""] ?? "—",
        regular: row?.regularMinutes ?? 0,
        additional: row?.additionalMinutes ?? 0,
        overtime: row?.overtimeMinutes ?? 0,
        late: office?.lateMinutes ?? 0,
        early: office?.earlyMinutes ?? 0,
        breakMinutes: office?.breakMinutes ?? null,
        first: office?.checkIn ?? null,
        last: office?.checkout ?? null,
        events: [],
        remarks: row?.remarks,
      });
    }
  } else if (history.data?.site) {
    const [days, calendar] = history.data.site;
    const indexed = indexDays(days);
    for (const date of datesBetween(since, through)) {
      const day = summarize(employee.id, site.id, date, indexed, calendar, now);
      const recorded = indexed.has(`${employee.id}|${date}`);
      const status =
        !recorded && ["pending", "absent"].includes(day.status)
          ? "Not recorded"
          : STATUS_TEXT[day.status];
      const { mi, mo, ai, fo } = day.events;
      rows.push({
        date,
        status,
        source: sources[day.source ?? ""] ?? "—",
        shiftType: day.shiftType,
        regular: day.regular,
        ...(day.regularPayableMinutes !== undefined
          ? { regularPayableMinutes: day.regularPayableMinutes }
          : {}),
        ...(day.actualWorkMinutes !== undefined
          ? { actualWorkMinutes: day.actualWorkMinutes }
          : {}),
        additional: day.additional ?? 0,
        overtime: day.overtime,
        late: day.lateMorning + day.lateAfternoon,
        early: day.earlyDeparture,
        breakMinutes: day.breakMinutes,
        first: mi ?? ai,
        last: fo ?? mo,
        events: [
          ["Morning in", mi],
          ["Morning out", mo],
          ["Afternoon in", ai],
          ["Final out", fo],
          ["Overtime in", day.overtimeStart ?? null],
          ["Overtime out", day.overtimeEnd ?? null],
        ],
        remarks: day.remarks,
      });
    }
  }
  const totals = rows.reduce(
    (total, row) => ({
      present:
        total.present +
        (["Half day", "Half-day"].includes(row.status)
          ? 0.5
          : ["Present", "Late", "Checked in", "Late · checked in"].includes(row.status)
            ? 1
            : 0),
      absent: total.absent + Number(row.status === "Absent"),
      leave: total.leave + Number(["On leave", "On approved leave"].includes(row.status)),
      late: total.late + Number(row.late > 0),
      regular: total.regular + row.regular,
      additional: total.additional + row.additional,
      overtime: total.overtime + row.overtime,
    }),
    { present: 0, absent: 0, leave: 0, late: 0, regular: 0, additional: 0, overtime: 0 },
  );
  const time = (value: number | null) => (value === null ? "—" : formatShiftClock(value));
  const duration = (row: AttendanceEntry) =>
    row.actualWorkMinutes === undefined
      ? row.regular + row.additional + row.overtime
      : row.actualWorkMinutes;
  const hasFixedPay = rows.some((row) => row.regularPayableMinutes !== undefined);
  async function download() {
    try {
      await downloadReportWorkbook(`simex-${employee.employee_code}-attendance-${month}.xlsx`, {
        title: "Employee attendance report",
        context: `${employee.full_name} · ${employee.employee_code} · ${site.name} · ${since} to ${through}`,
        headers: [
          "Date",
          "Status",
          "Source",
          "Check-in",
          "Checkout",
          "Regular (min)",
          "Additional (min)",
          "Overtime (min)",
          "Late (min)",
          "Early (min)",
          "Break (min)",
          "Remarks",
          "Morning in",
          "Morning out",
          "Afternoon in",
          "Final out",
          "Overtime in",
          "Overtime out",
          "Shift Type",
          ...(hasFixedPay ? ["Actual worked (min)", "Fixed regular payable (min)"] : []),
        ],
        rows: rows.map((row) => [
          row.date,
          row.status,
          row.source,
          time(row.first),
          time(row.last),
          row.regular,
          row.additional,
          row.overtime,
          row.late,
          row.early,
          row.breakMinutes,
          row.remarks ?? "",
          ...row.events.map(([, value]) => time(value)),
          ...Array<string>(6 - row.events.length).fill(""),
          row.shiftType ? SHIFT_LABELS[row.shiftType] : "",
          ...(hasFixedPay ? [duration(row), row.regularPayableMinutes ?? null] : []),
        ]),
        totals: [
          "Total",
          null,
          null,
          null,
          null,
          totals.regular,
          totals.additional,
          totals.overtime,
        ],
      });
    } catch {
      toast.error("The attendance workbook could not be exported.");
    }
  }
  return (
    <div className="grid min-w-0 gap-5">
      <section
        aria-labelledby="attendance-period-heading"
        className="grid gap-3 rounded-lg border bg-card p-4"
      >
        <h3 id="attendance-period-heading" className="font-semibold">
          Attendance period
        </h3>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Month" htmlFor="employee-attendance-month" className="min-w-0">
            <InputMonth month={month} max={now.date.slice(0, 7)} change={setMonth} />
          </Field>
          <Button
            variant="outline"
            disabled={!rows.length || history.isFetching}
            onClick={() => void download()}
          >
            Download attendance report
          </Button>
        </div>
      </section>
      {!rangeAvailable ? (
        <p className="text-sm text-muted-foreground">No employment dates in this period.</p>
      ) : history.isPending ? (
        <PanelLoading />
      ) : history.isError ? (
        <PanelError onRetry={() => void history.refetch()} />
      ) : (
        <>
          <section aria-labelledby="attendance-summary-heading" className="grid gap-3">
            <h3 id="attendance-summary-heading" className="font-semibold">
              Attendance summary
            </h3>
            <div className="grid overflow-hidden rounded-lg border bg-card">
              <dl className="grid grid-cols-4 divide-x">
                {(
                  [
                    ["Present", totals.present],
                    ["Absent", totals.absent],
                    ["On leave", totals.leave],
                    ["Late arrivals", totals.late],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="min-w-0 px-2 py-2 sm:p-3">
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="mt-1 font-semibold tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
              <dl className="grid grid-cols-3 divide-x border-t">
                {(
                  [
                    ["Regular", totals.regular],
                    ["Additional", totals.additional],
                    ["Overtime", totals.overtime],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="min-w-0 px-2 py-2 sm:p-3">
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="mt-1 break-words font-semibold">{formatDuration(value)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>
          <section aria-labelledby="attendance-history-heading" className="grid gap-3">
            <h3 id="attendance-history-heading" className="font-semibold">
              Daily attendance history
            </h3>
            <p className="text-sm text-muted-foreground">
              Not recorded means no attendance entry was found. It is separate from a recorded
              absence.
            </p>
            <div className="hidden rounded-lg border md:block">
              <table className="w-full table-fixed text-left text-sm">
                <thead>
                  <tr className="border-b bg-muted">
                    {["Date", "Status", "Source", "Check-in", "Checkout", "Worked"].map((label) => (
                      <th
                        key={label}
                        className={`px-2 py-3 ${label === "Worked" ? "text-right" : ""}`}
                      >
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                {[...rows].reverse().map((row) => (
                  <tbody key={row.date} className="border-b last:border-b-0">
                    <tr>
                      {[
                        formatDate(row.date),
                        row.status,
                        row.source,
                        time(row.first),
                        time(row.last),
                        duration(row) === null ? "—" : formatDuration(duration(row) ?? 0, true),
                      ].map((value, index) => (
                        <td
                          key={index}
                          className={`break-words px-2 pt-3 align-top ${index === 5 ? "text-right tabular-nums" : ""}`}
                        >
                          {value}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td colSpan={6} className="px-2 pb-2">
                        <DayDetails row={row} />
                      </td>
                    </tr>
                  </tbody>
                ))}
              </table>
            </div>
            <div className="grid gap-3 md:hidden">
              {[...rows].reverse().map((row) => (
                <article key={row.date} className="grid gap-2 rounded-lg border bg-card p-4">
                  <div className="flex flex-wrap justify-between gap-2">
                    <strong>{formatDate(row.date)}</strong>
                    <span>{row.status}</span>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {row.source !== "—" && `${row.source} · `}
                    {duration(row) === null ? "—" : formatDuration(duration(row) ?? 0)}
                  </p>
                  {(row.first !== null || row.last !== null) && (
                    <p className="text-sm">
                      {time(row.first)} to {time(row.last)}
                    </p>
                  )}
                  <DayDetails row={row} />
                </article>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function InputMonth({
  month,
  max,
  change,
}: {
  month: string;
  max: string;
  change: (month: string) => void;
}) {
  return (
    <input
      type="month"
      id="employee-attendance-month"
      className={inputClass}
      value={month}
      max={max}
      onChange={(event) => {
        if (event.target.value && event.target.value <= max) change(event.target.value);
      }}
    />
  );
}

function DayDetails({ row }: { row: AttendanceEntry }) {
  if (row.source === "—" && !row.remarks) return <span className="block h-2" />;
  const fields = [
    ...(row.shiftType ? [["Shift Type", SHIFT_LABELS[row.shiftType]]] : []),
    ["Regular", formatDuration(row.regular)],
    ...(row.regularPayableMinutes === undefined
      ? []
      : [
          [
            "Actual worked",
            row.actualWorkMinutes == null
              ? "Not fully recorded"
              : formatDuration(row.actualWorkMinutes),
          ],
          ["Fixed regular payable", formatDuration(row.regularPayableMinutes)],
        ]),
    ["Additional", formatDuration(row.additional)],
    ["Overtime", formatDuration(row.overtime)],
    ["Late", formatDuration(row.late)],
    ["Early departure", formatDuration(row.early)],
    ["Break", row.breakMinutes === null ? "—" : formatDuration(row.breakMinutes)],
    ...row.events.map(([label, value]) => [label, value === null ? "—" : formatShiftClock(value)]),
  ];
  return (
    <details className="text-sm">
      <summary className="min-h-11 cursor-pointer py-2 text-foreground">Shift details</summary>
      <dl className="mb-2 grid grid-cols-2 gap-3 md:grid-cols-4">
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {row.remarks && <p className="break-words pb-2">{row.remarks}</p>}
    </details>
  );
}
