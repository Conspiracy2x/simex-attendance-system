import { useQuery } from "@tanstack/react-query";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  EVENT_LABELS,
  STATUS_TEXT,
  formatClock,
  formatDate,
  formatDuration,
  formatInstant,
  SHIFT_LABELS,
  type EventType,
} from "@/lib/attendance-rules";
import type { DayFacts, Summary } from "@/lib/day-breakdown";
import { fetchTimeline, soKeys, type Employee } from "@/lib/site-office";
import { useStaff } from "./queries";
import { Pill, decisionTone } from "./ui";

const MODES: Record<string, string> = {
  team: "Team attendance",
  custom: "Custom group",
  individual: "Individual attendance",
  qr: "QR scan",
};
const label = (event: string) => EVENT_LABELS[event as EventType] ?? event;

/** One worker's complete day: every recorded event, who recorded it and the photographs. */
export function DayTimeline({
  employee,
  date,
  teamName,
  summary,
  facts,
  onClose,
}: {
  employee: Pick<Employee, "id" | "full_name" | "employee_code">;
  date: string;
  teamName: string;
  summary: Summary & { remarks?: string };
  facts: DayFacts;
  onClose: () => void;
}) {
  const imported = summary.source === "excel";
  const timeline = useQuery({
    queryKey: soKeys.timeline(employee.id, date),
    queryFn: () => fetchTimeline(employee.id, date),
    enabled: !imported,
  });
  const staff = useStaff();
  const who = (id: string | null) =>
    staff.data?.find((s) => s.user_id === id)?.full_name ?? "A manager";
  const ev = summary.events;
  const figures: [string, string][] = [
    ["Morning in", formatClock(ev.mi)],
    ["Morning out", formatClock(ev.mo)],
    ["Afternoon in", formatClock(ev.ai)],
    ["Final out", formatClock(ev.fo)],
    ["Late", facts.late > 0 ? formatDuration(facts.late) : "—"],
    ["Left early", summary.earlyDeparture > 0 ? formatDuration(summary.earlyDeparture) : "—"],
    ["Break", summary.breakMinutes === null ? "—" : formatDuration(summary.breakMinutes)],
    ["Worked", summary.worked > 0 ? formatDuration(summary.worked) : "—"],
    [
      facts.overtimeRunning ? "Overtime so far" : "Overtime",
      facts.overtime > 0 ? formatDuration(facts.overtime) : "—",
    ],
  ];
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{employee.full_name}</DialogTitle>
          <DialogDescription>
            {employee.employee_code}
            {teamName ? ` · ${teamName}` : ""} · {formatDate(date)} · Bangladesh time
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          <Pill tone={summary.status === "present" ? "good" : "neutral"}>
            {STATUS_TEXT[summary.status]}
          </Pill>
          {summary.shiftType && <Pill>{SHIFT_LABELS[summary.shiftType]}</Pill>}
          {imported && <Pill>Historical Excel import</Pill>}
          {facts.working ? <Pill tone="brand">Working now</Pill> : null}
          {facts.onBreak ? <Pill>On break</Pill> : null}
          {facts.late > 0 ? <Pill tone="warn">Late {formatDuration(facts.late)}</Pill> : null}
          {facts.missing.map((m) => (
            <Pill key={m} tone="bad">
              Missing {label(m).toLowerCase()}
            </Pill>
          ))}
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg border bg-muted/40 p-3 text-sm sm:grid-cols-3">
          {figures.map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-muted-foreground">{k}</dt>
              <dd className="font-medium tabular-nums text-foreground">{v}</dd>
            </div>
          ))}
        </dl>
        <h3 className="text-sm font-semibold">Timeline</h3>
        {imported ? (
          <div className="grid gap-1 rounded-md border p-3 text-sm text-muted-foreground">
            <p>These hours were imported from a workbook. No live GPS or photos were recorded.</p>
            {summary.remarks && <p className="break-words">{summary.remarks}</p>}
          </div>
        ) : timeline.isPending ? (
          <PanelLoading />
        ) : timeline.isError ? (
          <PanelError onRetry={() => void timeline.refetch()} />
        ) : timeline.data.entries.length === 0 && timeline.data.corrections.length === 0 ? (
          <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
            Nothing was recorded for this worker on this date.
          </p>
        ) : (
          <ol className="grid gap-3">
            {timeline.data.entries.map((r) => (
              <li key={r.id} className="rounded-lg border bg-card p-3 text-sm">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                  <p className="min-w-0 font-medium text-foreground">{label(r.event)}</p>
                  <p className="font-semibold tabular-nums text-foreground">
                    {formatInstant(r.recordedAt, summary.shiftType === "night")}
                  </p>
                </div>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  Recorded by {who(r.recordedBy)} · {MODES[r.mode] ?? r.mode} ·{" "}
                  {r.gpsVerified
                    ? "location verified"
                    : `location not verified${r.exceptionStatus ? ` (exception ${r.exceptionStatus})` : ""}`}
                </p>
                {r.exceptionReason ? (
                  <p className="text-xs leading-5 text-muted-foreground">
                    Exception reason: {r.exceptionReason}
                  </p>
                ) : null}
                {r.status !== "confirmed" ? (
                  <div className="mt-2">
                    <Pill tone={decisionTone(r.status)}>
                      {r.status === "pending" ? "Waiting for Admin approval" : "Rejected"}
                    </Pill>
                  </div>
                ) : null}
                {r.photos.length > 0 ? (
                  <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {r.photos.map((p) => {
                      const url = timeline.data.links[p.path];
                      return (
                        <li key={p.id}>
                          {url ? (
                            <a href={url} target="_blank" rel="noreferrer">
                              <img
                                src={url}
                                alt={`${label(r.event)} photograph`}
                                loading="lazy"
                                className="aspect-[4/3] w-full rounded-md border object-cover"
                              />
                            </a>
                          ) : (
                            <p className="grid min-h-20 place-content-center rounded-md border border-dashed p-2 text-center text-xs text-muted-foreground">
                              {p.removed
                                ? "Removed under the photo retention policy"
                                : "Not available right now"}
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </li>
            ))}
            {timeline.data.corrections.map((c) => (
              <li key={c.id} className="rounded-lg border border-dashed bg-card p-3 text-sm">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                  <p className="min-w-0 font-medium text-foreground">
                    Correction · {label(c.event)}
                  </p>
                  <Pill tone={decisionTone(c.status)}>{c.status}</Pill>
                </div>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  {c.remove
                    ? "Remove the record"
                    : `Set to ${formatInstant(c.proposed_time, summary.shiftType === "night")}`}{" "}
                  (was{" "}
                  {c.original_time
                    ? formatInstant(c.original_time, summary.shiftType === "night")
                    : "nothing recorded"}
                  ) · requested by {who(c.requested_by)}
                  {c.reviewed_by ? ` · decided by ${who(c.reviewed_by)}` : ""}
                </p>
                <p className="text-xs leading-5 text-muted-foreground">Reason: {c.reason}</p>
              </li>
            ))}
          </ol>
        )}
      </DialogContent>
    </Dialog>
  );
}
