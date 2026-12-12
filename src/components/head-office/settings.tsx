import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { OfficeTime } from "@/components/head-office/attendance";
import { useSiteOffice } from "@/components/site-office/context";
import { Empty, inputClass, PageTitle } from "@/components/site-office/ui";
import { Button } from "@/components/ui/button";
import { formatClock, formatDate, formatDuration } from "@/lib/attendance-rules";
import { officeSchedule, saveOfficeSchedule } from "@/lib/head-office";
import { fetchCalendar, soKeys, type Site } from "@/lib/site-office";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function OfficeSettings({ site }: { site: Site }) {
  const { isAdmin, now } = useSiteOffice();
  const queryClient = useQueryClient();
  const [effective, setEffective] = useState(now.date);
  const [start, setStart] = useState<number | null>(null);
  const [end, setEnd] = useState<number | null>(null);
  const [overtimeAfter, setOvertimeAfter] = useState<number | null>(null);
  const [overtimeBasis, setOvertimeBasis] = useState<"end" | "threshold">("threshold");
  const [days, setDays] = useState<number[]>([]);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const calendar = useQuery({
    queryKey: soKeys.calendar(site.id, now.date, now.date),
    queryFn: () => fetchCalendar(site.id, now.date, now.date),
  });
  if (!isAdmin) return <Empty title="Admin access required" />;
  if (calendar.isPending) return <PanelLoading />;
  if (calendar.isError) return <PanelError onRetry={() => void calendar.refetch()} />;
  const schedule = officeSchedule(calendar.data.versions, now.date);
  return (
    <div className="grid gap-4">
      <PageTitle
        title="Office settings"
        description="Set workdays, hours and overtime eligibility. Payroll settings control overtime pay."
      />
      {schedule && (
        <div className="rounded-lg border bg-card p-3 text-sm">
          <p className="font-semibold">Current office hours</p>
          <p>
            {formatClock(schedule.start)}–{formatClock(schedule.end)} ·{" "}
            {formatDuration(schedule.breakMinutes)}
            break
          </p>
          <p>Working days: {schedule.days.map((day) => WEEKDAYS[day]).join(", ")}</p>
          <p>
            Overtime:{" "}
            {schedule.overtimeAfter === null
              ? "Disabled"
              : `Eligible after ${formatClock(schedule.overtimeAfter)}`}
          </p>
        </div>
      )}
      <form
        className="grid gap-4 rounded-lg border bg-card p-4"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          if (start === null || end === null || !days.length) {
            setNotice("Set start and end times and choose at least one working day.");
            return;
          }
          setNotice("");
          setBusy(true);
          try {
            await saveOfficeSchedule(site.id, effective, {
              start,
              end,
              days,
              overtimeAfter,
              overtimeBasis,
              breakMinutes: Number(form.get("break")),
              graceMinutes: Number(form.get("grace")),
            });
            setNotice("Office schedule saved.");
            await queryClient.invalidateQueries({ queryKey: soKeys.all });
          } catch (error) {
            setNotice(
              (error as { message?: string }).message ?? "The schedule could not be saved.",
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2 className="font-semibold">
          {schedule ? "Add an effective-dated schedule" : "Set the first office schedule"}
        </h2>
        <p className="text-sm text-muted-foreground">
          Choose a first effective date that covers any historical attendance you plan to enter.
        </p>
        <label className="grid max-w-xs gap-1 text-sm">
          Effective date
          <input
            type="date"
            required
            className={inputClass}
            value={effective}
            onChange={(event) => setEffective(event.target.value)}
          />
        </label>
        <div className="grid gap-3 md:grid-cols-2">
          <OfficeTime
            label="Office start"
            value={start}
            placeholder={now.minutes}
            change={setStart}
          />
          <OfficeTime label="Office end" value={end} placeholder={now.minutes} change={setEnd} />
          <label className="grid gap-1 text-sm">
            Break (minutes)
            <input name="break" className={inputClass} type="number" required min={0} max={1438} />
          </label>
          <label className="grid gap-1 text-sm">
            Late arrival grace (minutes)
            <input name="grace" className={inputClass} type="number" required min={0} max={1438} />
          </label>
        </div>
        <fieldset className="flex flex-wrap gap-2">
          <legend className="mb-2 text-sm font-medium">Working days</legend>
          {WEEKDAYS.map((day, index) => (
            <label
              key={day}
              className="flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm"
            >
              <input
                type="checkbox"
                checked={days.includes(index)}
                onChange={(event) =>
                  setDays((previous) =>
                    event.target.checked
                      ? [...previous, index]
                      : previous.filter((number) => number !== index),
                  )
                }
              />
              {day}
            </label>
          ))}
        </fieldset>
        <div className="grid gap-3 md:grid-cols-2">
          <OfficeTime
            label="Overtime threshold"
            value={overtimeAfter}
            placeholder={end ?? now.minutes}
            change={setOvertimeAfter}
            optional
          />
          {overtimeAfter !== null && (
            <label className="grid gap-1 self-start text-sm">
              Count eligible overtime from
              <select
                className={inputClass}
                value={overtimeBasis}
                onChange={(event) => setOvertimeBasis(event.target.value as "threshold" | "end")}
              >
                <option value="threshold">Overtime threshold</option>
                <option value="end">Office end time</option>
              </select>
            </label>
          )}
        </div>
        {notice && (
          <p role="status" className="text-sm">
            {notice}
          </p>
        )}
        <Button className="justify-self-start" disabled={busy}>
          Save office schedule
        </Button>
      </form>
      {calendar.data.versions.filter(
        ({ policy }) =>
          policy && typeof policy === "object" && !Array.isArray(policy) && policy["office"],
      ).length > 0 && (
        <details className="rounded-lg border bg-card p-3">
          <summary className="cursor-pointer font-medium">Schedule history</summary>
          <ul className="mt-2 grid gap-1 text-sm">
            {calendar.data.versions
              .filter(
                ({ policy }) =>
                  policy &&
                  typeof policy === "object" &&
                  !Array.isArray(policy) &&
                  policy["office"],
              )
              .map((version) => {
                const entry = officeSchedule([version], version.effective_from);
                return (
                  <li key={version.id}>
                    From {formatDate(version.effective_from)} · {formatClock(entry?.start ?? null)}–
                    {formatClock(entry?.end ?? null)}
                  </li>
                );
              })}
          </ul>
        </details>
      )}
    </div>
  );
}
