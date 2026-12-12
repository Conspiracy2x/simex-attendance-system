import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  STATUS_TEXT,
  formatClock,
  formatDuration,
  rulesForDate,
  toMinutes,
  type Policy,
} from "@/lib/attendance-rules";
import { locationVerdict } from "@/lib/geo";
import { manualWorkMinutes, type ManualPunches } from "@/lib/manual-work-minutes";
import { usePayrollAccess, usePayrollScope } from "@/lib/payroll/api";
import { previewManualDaySalary } from "@/lib/payroll/payroll.functions";
import { payrollMoney } from "@/lib/payroll/presentation";
import { historyHours } from "@/lib/payroll/historical-workbook";
import type { HistoricalAttendanceRow } from "@/lib/payroll/historical-types";
import { fetchManualRoster, submitManualAttendance } from "@/lib/reviewed-attendance";
import {
  dayKey,
  fetchCalendar,
  fetchDays,
  fetchTeams,
  friendlyError,
  indexDays,
  soKeys,
  summarize,
  type Site,
} from "@/lib/site-office";
import { useSiteOffice } from "./context";
import { TimeField } from "./time-field";
import { useGps } from "./use-gps";
import { inputClass, Notice, PageTitle, Pill } from "./ui";

const FIELDS = {
  mi: "First shift in",
  mo: "First shift out",
  ai: "Second shift in",
  fo: "Second shift out",
  oi: "Overtime start",
  oo: "Overtime end",
} as const;
const SHIFT_FIELDS = ["mi", "mo", "ai", "fo"] as const;

type FormState = {
  mode: "times" | "hours" | "absent" | "leave";
  times: Record<keyof ManualPunches, string>;
  regular: string;
  additional: string;
  overtime: string;
  half: boolean;
  remarks: string;
};
const empty: FormState = {
  mode: "hours",
  times: { mi: "", mo: "", ai: "", fo: "", oi: "", oo: "" },
  regular: "",
  additional: "",
  overtime: "",
  half: false,
  remarks: "",
};

const currentEmpty: FormState = { ...empty, mode: "times" };

function draftRow(
  employeeId: string,
  date: string,
  value: FormState,
  policy: Policy,
): HistoricalAttendanceRow {
  const { mode, times, remarks, half } = value;
  const punches =
    mode === "times"
      ? {
          mi: times.mi ? toMinutes(times.mi) : null,
          mo: times.mo ? toMinutes(times.mo) : null,
          ai: times.ai ? toMinutes(times.ai) : null,
          fo: times.fo ? toMinutes(times.fo) : null,
          oi: times.oi ? toMinutes(times.oi) : null,
          oo: times.oo ? toMinutes(times.oo) : null,
        }
      : null;
  const minutes = punches ? manualWorkMinutes(punches, policy) : null;
  const hours = (text: string) => (text.trim() ? historyHours(text.trim()) : 0);
  const regularMinutes = minutes?.regularMinutes ?? (mode === "hours" ? hours(value.regular) : 0);
  const additionalMinutes =
    minutes?.additionalMinutes ?? (mode === "hours" ? hours(value.additional) : 0);
  const overtimeMinutes =
    minutes?.overtimeMinutes ?? (mode === "hours" ? hours(value.overtime) : 0);
  const total = regularMinutes + additionalMinutes + overtimeMinutes;
  if (
    (punches && minutes === null) ||
    !Number.isFinite(total) ||
    total > 1440 ||
    (mode === "hours" && total <= 0)
  )
    throw new Error("Enter complete shift times or valid hours totaling at most 24.");
  if (remarks.trim().length < 5) throw new Error("Enter a reason of at least five characters.");
  return {
    employeeId,
    date,
    regularMinutes,
    additionalMinutes,
    overtimeMinutes,
    status:
      mode === "absent" || mode === "leave"
        ? mode
        : half || (punches && (punches.mi === null || punches.ai === null))
          ? "half_day"
          : "present",
    reference: null,
    ...(punches ? { punches } : {}),
    remarks: remarks.trim(),
  };
}

function AttendanceFields({
  value,
  change,
  id,
  current,
}: {
  value: FormState;
  change: (value: FormState) => void;
  id: string;
  current: boolean;
}) {
  return (
    <div className="grid gap-3">
      <label className="grid max-w-xs gap-1 text-sm">
        Attendance type
        <select
          className={inputClass}
          value={value.mode}
          onChange={(event) => change({ ...value, mode: event.target.value as FormState["mode"] })}
        >
          {!current && <option value="hours">Working hours</option>}
          <option value="times">Shift times</option>
          {!current && <option value="absent">Absent</option>}
          <option value="leave">Approved leave</option>
        </select>
      </label>
      {value.mode === "times" && (
        <div className="grid gap-3 sm:grid-cols-2">
          {(Object.keys(FIELDS) as (keyof ManualPunches)[]).map((key) => (
            <div key={key} className="grid gap-1 text-sm">
              <label className="flex min-h-9 items-center gap-2">
                <input
                  type="checkbox"
                  checked={!!value.times[key]}
                  onChange={(event) =>
                    change({
                      ...value,
                      times: { ...value.times, [key]: event.target.checked ? "00:00" : "" },
                    })
                  }
                />
                {FIELDS[key]}
              </label>
              {value.times[key] && (
                <TimeField
                  id={`${id}-${key}`}
                  label={FIELDS[key]}
                  value={value.times[key]}
                  onChange={(next) => change({ ...value, times: { ...value.times, [key]: next } })}
                />
              )}
            </div>
          ))}
        </div>
      )}
      {value.mode === "hours" && (
        <div className="grid gap-2 sm:grid-cols-3">
          {(["regular", "additional", "overtime"] as const).map((key) => (
            <label key={key} className="grid gap-1 text-sm capitalize">
              {key} hours
              <input
                className={inputClass}
                placeholder="0"
                inputMode="decimal"
                value={value[key]}
                onChange={(event) => change({ ...value, [key]: event.target.value })}
              />
            </label>
          ))}
        </div>
      )}
      {(value.mode === "times" || value.mode === "hours") && (
        <label className="flex min-h-9 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={value.half}
            onChange={(event) => change({ ...value, half: event.target.checked })}
          />{" "}
          Half day
        </label>
      )}
      <label className="grid gap-1 text-sm">
        Reason for the entry
        <textarea
          className={inputClass}
          rows={2}
          maxLength={500}
          value={value.remarks}
          onChange={(event) => change({ ...value, remarks: event.target.value })}
        />
      </label>
    </div>
  );
}

export function ManualAttendance({ site }: { site: Site }) {
  const { isAdmin, now } = useSiteOffice();
  const cache = useQueryClient();
  const gps = useGps();
  const payroll = usePayrollAccess();
  const payrollScope = usePayrollScope();
  const canPreview = payroll.isSuccess && payroll.data.capabilities.includes("view");
  const yesterday = new Date(Date.parse(now.date) - 86_400_000).toISOString().slice(0, 10);
  const [date, setDate] = useState(yesterday);
  const [team, setTeam] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [defaults, setDefaults] = useState<FormState>(empty);
  const [edits, setEdits] = useState<Record<string, FormState>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [outcome, setOutcome] = useState<"warn" | "good" | "bad" | "neutral">("neutral");
  const [checked, setChecked] = useState<HistoricalAttendanceRow[]>([]);
  const [previewEmployee, setPreviewEmployee] = useState("");
  const current = date === now.date;
  const reading = gps.state.status === "ready" ? gps.state.reading : null;
  const gpsVerdict = current ? locationVerdict(site, reading, Date.now()) : null;
  const validDate = !!date && date <= now.date;
  const previewRow = checked.find((row) => row.employeeId === previewEmployee);
  const salaryPreview = useQuery({
    queryKey: [...payrollScope, "manual-day-preview", previewRow],
    queryFn: () =>
      previewManualDaySalary({
        data: { site: site.id, employeeId: previewRow!.employeeId, row: previewRow! },
      }),
    enabled: isAdmin && canPreview && !!previewRow,
    retry: false,
    gcTime: 0,
  });
  const query = useQuery({
    queryKey: ["site-office", "manual", site.id, date],
    enabled: isAdmin && validDate,
    queryFn: async () => {
      const [employees, teams, days, calendar] = await Promise.all([
        fetchManualRoster(site.id, date),
        fetchTeams(site.id),
        fetchDays(date, date, site.id),
        fetchCalendar(site.id, date, date),
      ]);
      return { employees, teams, days: indexDays(days), calendar };
    },
  });
  const filtered = (query.data?.employees ?? []).filter(
    (person) =>
      (!team || person.teamId === team) &&
      `${person.name} ${person.code}`.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const picked = useMemo(() => new Set(selected), [selected]);
  const dirty = selected.length > 0 || (defaults !== empty && defaults !== currentEmpty);
  useBlocker({
    shouldBlockFn: () => dirty && !window.confirm("Discard the unsaved attendance entries?"),
    enableBeforeUnload: dirty,
  });

  const policy = query.data ? rulesForDate(query.data.calendar.versions, date).policy : null;

  async function review(save: boolean) {
    if (busy || !selected.length || !policy) return;
    if (current && !locationVerdict(site, reading, Date.now()).ok) {
      setOutcome("warn");
      setMessage(
        "Check your location inside the site before reviewing or saving today's attendance.",
      );
      return;
    }
    setBusy(true);
    setMessage("");
    setOutcome("neutral");
    try {
      if (!save) setChecked([]);
      const rows = save
        ? checked
        : selected.map((id) => {
            try {
              return draftRow(id, date, edits[id] ?? defaults, policy);
            } catch (error) {
              const name =
                query.data?.employees.find((person) => person.id === id)?.name ?? "Employee";
              throw new Error(
                `${name}. ${error instanceof Error ? error.message : "Check the entry."}`,
              );
            }
          });
      if (!rows.length) return;
      const result = await submitManualAttendance(
        site.id,
        date,
        rows,
        !save,
        current ? (reading ?? undefined) : undefined,
      );
      if (!save && Array.isArray(result)) {
        const issues = result.flatMap((reason, index) =>
          reason
            ? [
                `${query.data?.employees.find((person) => person.id === rows[index]?.employeeId)?.name ?? "Employee"}. ${reason}`,
              ]
            : [],
        );
        if (issues.length) {
          setOutcome("warn");
          setMessage(issues.join("\n"));
          return;
        }
        setChecked(rows);
        setMessage(`Review ${rows.length} attendance entries below, then save.`);
      } else if (save) {
        setSelected([]);
        setChecked([]);
        setEdits({});
        setDefaults(current ? currentEmpty : empty);
        await Promise.all([
          cache.invalidateQueries({ queryKey: soKeys.all }),
          cache.invalidateQueries({ queryKey: ["payroll"] }),
        ]);
        setOutcome("good");
        setMessage(`Saved ${rows.length} manual attendance entries.`);
      }
    } catch (error) {
      setOutcome("bad");
      setMessage(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }

  if (!isAdmin) return <p>Manual attendance requires site administrator access.</p>;
  const standard = policy
    ? {
        mi: policy.morningStart,
        mo: policy.morningEnd,
        ai: policy.afternoonStart,
        fo: policy.regularEnd,
        oi: "",
        oo: "",
      }
    : null;

  return (
    <div className="page-flow mx-auto max-w-7xl">
      <PageTitle
        title="Manual attendance"
        description={`${site.name} · Record completed shifts or enter attendance from a past date.`}
      >
        <Button asChild variant="outline">
          <Link to="/site-office/attendance">Live attendance</Link>
        </Button>
      </PageTitle>
      <fieldset className="workspace-card grid gap-3 sm:grid-cols-3" disabled={busy}>
        <label className="grid gap-1 text-sm">
          Attendance date
          <input
            type="date"
            className={inputClass}
            value={date}
            max={now.date}
            disabled={dirty}
            onChange={(event) => {
              const next = event.target.value;
              setDate(next);
              setDefaults(next === now.date ? currentEmpty : empty);
              setEdits({});
              setChecked([]);
              setPreviewEmployee("");
            }}
          />
        </label>
        <label className="grid gap-1 text-sm">
          Team
          <select
            className={inputClass}
            value={team}
            onChange={(event) => setTeam(event.target.value)}
          >
            <option value="">All teams</option>
            {query.data?.teams.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Find employee
          <input
            className={inputClass}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Name or code"
          />
        </label>
      </fieldset>
      {!validDate && <p className="text-sm">Choose today or an earlier date.</p>}
      {current && (
        <section className="grid gap-2 rounded-lg border bg-card p-3">
          <h2 className="font-semibold">Location for today’s attendance</h2>
          <p className="text-sm text-muted-foreground">
            Check your location from inside the site. Use only shift times that have already passed.
            Use Live attendance for a shift still in progress.
          </p>
          <Button
            type="button"
            variant="outline"
            className="w-fit"
            disabled={gps.state.status === "locating"}
            onClick={gps.locate}
          >
            {gps.state.status === "locating" ? "Checking location…" : "Check location"}
          </Button>
          <p className="text-sm" role="status">
            {gps.state.status === "error" ? gps.state.message : gpsVerdict?.message}
          </p>
        </section>
      )}
      {query.isError && <p role="alert">{query.error.message}</p>}
      {query.isFetching && <p role="status">Loading attendance…</p>}
      {query.data && (
        <>
          <details className="rounded-xl border bg-card p-3 sm:p-4">
            <summary className="cursor-pointer rounded-sm text-sm font-semibold">
              Shared hours and remarks
            </summary>
            <p className="mt-2 text-sm text-muted-foreground">
              Choose employees below, then enter common times or hours here. You can edit individual
              entries separately.
            </p>
            <fieldset className="mt-3 grid gap-3" disabled={busy}>
              <AttendanceFields
                value={defaults}
                id="manual-bulk"
                current={current}
                change={(next) => {
                  setDefaults(next);
                  setChecked([]);
                }}
              />
              {standard && !current && (
                <Button
                  className="w-fit"
                  variant="outline"
                  onClick={() => {
                    setDefaults({ ...defaults, mode: "times", times: standard });
                    setChecked([]);
                  }}
                >
                  Use standard shift times
                </Button>
              )}
            </fieldset>
          </details>
          <section
            className="attendance-register grid min-w-0 gap-2"
            aria-label="Employee attendance register"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                disabled={busy}
                variant="outline"
                onClick={() => {
                  setSelected([
                    ...new Set([
                      ...selected,
                      ...filtered
                        .filter((person) => !query.data.days.has(dayKey(person.id, date)))
                        .map((person) => person.id),
                    ]),
                  ]);
                  setChecked([]);
                }}
              >
                Select matching employees
              </Button>
              <span className="text-sm">
                {selected.length} selected{dirty ? " · Unsaved changes" : ""}
              </span>
              {dirty && (
                <Button
                  disabled={busy}
                  variant="ghost"
                  onClick={() => {
                    setSelected([]);
                    setEdits({});
                    setDefaults(current ? currentEmpty : empty);
                    setChecked([]);
                  }}
                >
                  Clear draft
                </Button>
              )}
            </div>
            {filtered.length > 0 && (
              <div className="register-header register-row gap-2.5 rounded-lg bg-muted py-2.5 text-xs font-medium">
                <span>Employee</span>
                <span>Team</span>
                <span>First in</span>
                <span>First out</span>
                <span>Second in</span>
                <span>Second out</span>
                <span>Worked</span>
                <span>Status</span>
                <span>Reason</span>
              </div>
            )}
            {filtered.map((person) => {
              const existing = query.data.days.get(dayKey(person.id, date));
              const summary = existing
                ? summarize(person.id, site.id, date, query.data.days, query.data.calendar, now)
                : null;
              const selectedValues = picked.has(person.id) ? (edits[person.id] ?? defaults) : null;
              const teamName = query.data.teams.find((item) => item.id === person.teamId)?.name;
              const status = summary
                ? STATUS_TEXT[summary.status]
                : selectedValues?.mode === "absent"
                  ? "Absent"
                  : selectedValues?.mode === "leave"
                    ? "Approved leave"
                    : selectedValues?.half
                      ? "Half day"
                      : selectedValues
                        ? "Draft"
                        : "Not recorded";
              return (
                <div
                  key={person.id}
                  className="register-row workspace-card grid min-w-0 items-center gap-2.5"
                >
                  <label className="flex min-h-10 items-center gap-2">
                    <input
                      type="checkbox"
                      disabled={busy || !!existing}
                      checked={picked.has(person.id)}
                      onChange={(event) => {
                        setSelected(
                          event.target.checked
                            ? [...selected, person.id]
                            : selected.filter((id) => id !== person.id),
                        );
                        setChecked([]);
                      }}
                    />
                    <span className="min-w-0 break-words text-sm">
                      {person.name} · {person.code}
                    </span>
                  </label>
                  <span className="register-cell break-words text-xs">
                    {teamName ?? "Unassigned"}
                  </span>
                  {SHIFT_FIELDS.map((key) => (
                    <span
                      key={key}
                      className="register-cell whitespace-nowrap text-xs tabular-nums"
                    >
                      {formatClock(
                        summary?.events[key] ??
                          (selectedValues?.mode === "times" && selectedValues.times[key]
                            ? toMinutes(selectedValues.times[key])
                            : null),
                      )}
                    </span>
                  ))}
                  <span className="register-cell text-xs tabular-nums">
                    {summary ? formatDuration(summary.worked) : "—"}
                  </span>
                  <span className="register-cell text-xs">{status}</span>
                  <span
                    className="register-cell truncate text-xs"
                    title={existing?.reviewed?.remarks ?? selectedValues?.remarks}
                  >
                    {existing?.reviewed?.remarks || selectedValues?.remarks || "—"}
                  </span>
                  {summary ? (
                    <div className="text-sm register-details">
                      <span className="register-mobile">
                        {STATUS_TEXT[summary.status]} · {formatDuration(summary.worked)} ·{" "}
                      </span>
                      {summary.source}
                      <p className="register-mobile">
                        {SHIFT_FIELDS.map((key) => formatClock(summary.events[key])).join(" / ")}
                      </p>
                      <Link to="/site-office/corrections" className="underline">
                        Review corrections
                      </Link>
                    </div>
                  ) : selectedValues ? (
                    <details className="col-span-full">
                      <summary className="cursor-pointer py-2 text-sm">Edit this employee</summary>
                      <fieldset disabled={busy}>
                        <AttendanceFields
                          value={selectedValues}
                          id={person.id}
                          current={current}
                          change={(next) => {
                            setEdits({ ...edits, [person.id]: next });
                            setChecked([]);
                          }}
                        />
                      </fieldset>
                    </details>
                  ) : (
                    <span className="register-mobile text-sm">
                      <Pill>Not recorded</Pill>
                    </span>
                  )}
                </div>
              );
            })}
            {filtered.length === 0 && <p className="text-sm">No matching employees.</p>}
          </section>
          {message && (
            <Notice tone={outcome}>
              <p className="whitespace-pre-line">{message}</p>
            </Notice>
          )}
          {checked.length > 0 && (
            <ul className="max-h-52 overflow-auto rounded-lg border p-3 text-sm">
              {checked.map((row) => {
                const employee = query.data.employees.find(
                  (person) => person.id === row.employeeId,
                );
                const days = new Map();
                days.set(dayKey(row.employeeId, date), {
                  employeeId: row.employeeId,
                  date,
                  mi: null,
                  mo: null,
                  ai: null,
                  fo: null,
                  ...row.punches,
                  corrected: false,
                  reviewed: { ...row, source: "manual" },
                });
                const s = summarize(row.employeeId, site.id, date, days, query.data.calendar, now);
                return (
                  <li key={row.employeeId} className="py-1">
                    {employee?.name} · {STATUS_TEXT[s.status]} · {formatDuration(s.worked)} worked ·{" "}
                    {formatDuration(s.regular)} regular · {formatDuration(row.additionalMinutes)}{" "}
                    additional · {formatDuration(s.overtime)} overtime ·{" "}
                    {formatDuration(s.lateMorning + s.lateAfternoon)} late ·{" "}
                    {formatDuration(s.earlyDeparture)} early
                    {row.punches?.oi != null && row.punches.oo != null && (
                      <p>
                        Overtime recorded {formatClock(row.punches.oi)} to{" "}
                        {formatClock(row.punches.oo)}
                      </p>
                    )}
                    {canPreview && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setPreviewEmployee(row.employeeId)}
                      >
                        Preview daily earnings
                      </Button>
                    )}
                    {canPreview && previewEmployee === row.employeeId && (
                      <div role="status" className="text-muted-foreground">
                        {salaryPreview.isPending && "Estimating daily earnings…"}
                        {salaryPreview.isError && salaryPreview.error.message}
                        {salaryPreview.data && (
                          <>
                            Estimated earnings {payrollMoney(salaryPreview.data.estimatedPay)} ·
                            regular {payrollMoney(salaryPreview.data.regular)} · overtime{" "}
                            {payrollMoney(salaryPreview.data.overtime)}.
                            {salaryPreview.data.overtimePending && " Overtime approval is pending."}
                            {
                              " This includes daily allowances and absence deductions. Monthly adjustments and payments are separate."
                            }
                          </>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <div className="attendance-action flex flex-wrap gap-2">
            <Button
              disabled={busy || selected.length === 0 || (current && !gpsVerdict?.ok)}
              variant="outline"
              onClick={() => void review(false)}
            >
              Review entries
            </Button>
            <Button
              disabled={busy || checked.length === 0 || (current && !gpsVerdict?.ok)}
              onClick={() => void review(true)}
            >
              Save manual attendance
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
