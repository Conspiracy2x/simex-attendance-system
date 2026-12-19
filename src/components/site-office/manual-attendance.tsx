import {
  employeeShiftPolicy,
  fixedPayMinutes,
  fixedPayPunches,
  workPolicyOn,
  type EmployeeWorkPolicy,
} from "@/lib/employee-work-policy";
import { detectRecordedShift, resolveShiftTimeline, shiftPolicy } from "@/lib/site-shifts";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  STATUS_TEXT,
  formatClock,
  formatDuration,
  rulesForDate,
  toMinutes,
  type Policy,
} from "@/lib/attendance-rules";
import { manualWorkMinutes, type ManualPunches } from "@/lib/manual-work-minutes";
import { usePayrollAccess, usePayrollScope } from "@/lib/payroll/api";
import { previewManualDaySalary } from "@/lib/payroll/payroll.functions";
import { payrollMoney } from "@/lib/payroll/presentation";
import { historyHours, workbookPunch } from "@/lib/payroll/historical-workbook";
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
import {
  MANUAL_ATTENDANCE_RESTRICTION,
  useManualAttendanceAccess,
} from "./manual-attendance-access";
import { inputClass, Notice, PageTitle, Pill } from "./ui";

const FIELDS = {
  mi: "First shift in",
  mo: "First shift out",
  ai: "Second shift in",
  fo: "Second shift out",
  oi: "Overtime start",
  oo: "Overtime end",
} as const;
const REGISTER_PAGE_SIZE = 25;
const SHIFT_FIELDS = ["mi", "mo", "ai", "fo"] as const;

type FormState = {
  mode: "times" | "hours" | "absent" | "leave";
  shift: "auto" | "day" | "night";
  breakMinutes: string;
  times: Record<keyof ManualPunches, string>;
  regular: string;
  additional: string;
  overtime: string;
  half: boolean;
  remarks: string;
};
const empty: FormState = {
  mode: "hours",
  shift: "auto",
  breakMinutes: "",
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
  work?: EmployeeWorkPolicy,
): HistoricalAttendanceRow {
  const { mode, times, remarks, half } = value;
  const minute = (value: string) =>
    value ? (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? toMinutes(value) : NaN) : null;
  const punches =
    mode === "times"
      ? {
          mi: minute(times.mi),
          mo: minute(times.mo),
          ai: minute(times.ai),
          fo: minute(times.fo),
          oi: minute(times.oi),
          oo: minute(times.oo),
        }
      : null;
  const chosen = detectRecordedShift(
    policy,
    punches,
    value.shift === "auto" ? undefined : value.shift,
    /\bnight[ -]?shift\b/i.test(remarks),
    (shift) => employeeShiftPolicy(policy, shift, work),
  );
  if (work?.method === "fixed_pay") {
    const status = mode === "absent" || mode === "leave" ? mode : half ? "half_day" : "present";
    const shift = chosen.shift ?? (value.shift === "auto" ? undefined : value.shift);
    const breakMinutes = value.breakMinutes.trim() ? Number(value.breakMinutes) : null;
    const actual = punches && fixedPayPunches(punches, breakMinutes);
    const overtimeMinutes = value.overtime.trim() ? historyHours(value.overtime.trim()) : 0;
    const regularMinutes = fixedPayMinutes(status);
    if (
      (punches && (!actual || !actual.hasPunch || actual.invalid)) ||
      punches?.oi != null ||
      punches?.oo != null ||
      !Number.isInteger(overtimeMinutes) ||
      overtimeMinutes < 0 ||
      (actual?.minutes != null && overtimeMinutes > actual.minutes) ||
      regularMinutes + overtimeMinutes > 1440 ||
      (!regularMinutes && overtimeMinutes)
    )
      throw new Error("Check the actual punches and enter overtime as hours for approval.");
    if (remarks.trim().length < 5) throw new Error("Enter a reason of at least five characters.");
    return {
      employeeId,
      date,
      status,
      reference: null,
      regularMinutes,
      additionalMinutes: 0,
      overtimeMinutes,
      remarks: remarks.trim(),
      ...(shift ? { shiftType: shift } : {}),
      ...(punches ? { punches } : {}),
      ...(breakMinutes !== null && regularMinutes ? { breakMinutes } : {}),
    };
  }
  const needsShift = mode === "times" || mode === "hours";
  if (needsShift && (chosen.issue || !chosen.shift))
    throw new Error(chosen.issue ?? "Choose a shift before saving.");
  const schedule = employeeShiftPolicy(policy, chosen.shift ?? "day", work);
  const actualBreak = value.breakMinutes.trim() ? Number(value.breakMinutes.trim()) : null;
  const minutes = punches
    ? manualWorkMinutes(resolveShiftTimeline(punches, chosen.shift ?? "day"), schedule, actualBreak)
    : null;
  const hours = (text: string) => (text.trim() ? historyHours(text.trim()) : 0);
  const recorded = work?.method === "recorded";
  const explicitHours =
    recorded &&
    mode === "times" &&
    [value.regular, value.additional, value.overtime].some((amount) => amount.trim());
  const regularMinutes = explicitHours
    ? hours(value.regular)
    : recorded && minutes
      ? minutes.regularMinutes + minutes.additionalMinutes + minutes.overtimeMinutes
      : (minutes?.regularMinutes ?? (mode === "hours" ? hours(value.regular) : 0));
  const additionalMinutes = explicitHours
    ? hours(value.additional)
    : recorded && minutes
      ? 0
      : (minutes?.additionalMinutes ?? (mode === "hours" ? hours(value.additional) : 0));
  const overtimeMinutes = explicitHours
    ? hours(value.overtime)
    : recorded && minutes
      ? 0
      : (minutes?.overtimeMinutes ?? (mode === "hours" ? hours(value.overtime) : 0));
  const total = regularMinutes + additionalMinutes + overtimeMinutes;
  if (
    (punches && minutes === null) ||
    (actualBreak !== null &&
      (!Number.isInteger(actualBreak) || actualBreak < 0 || actualBreak >= 1440)) ||
    !Number.isFinite(total) ||
    total > 1440 ||
    (mode === "hours" && total <= 0)
  )
    throw new Error("Enter complete shift times or valid hours totaling at most 24.");
  if (remarks.trim().length < 5) throw new Error("Enter a reason of at least five characters.");
  return {
    employeeId,
    date,
    ...(chosen.shift ? { shiftType: chosen.shift } : {}),
    ...(actualBreak !== null && (mode === "times" || mode === "hours")
      ? { breakMinutes: actualBreak }
      : {}),
    regularMinutes,
    additionalMinutes,
    overtimeMinutes,
    status:
      mode === "absent" || mode === "leave"
        ? mode
        : half ||
            (punches &&
              (punches.mi === null || punches.ai === null) &&
              total <
                toMinutes(schedule.regularEnd) -
                  toMinutes(schedule.morningStart) -
                  (schedule.breakPaid
                    ? 0
                    : toMinutes(schedule.afternoonStart) - toMinutes(schedule.morningEnd)))
          ? "half_day"
          : "present",
    reference: null,
    ...(punches ? { punches } : {}),
    remarks: remarks.trim(),
  };
}

function RegisterTime({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const [active, setActive] = useState(false);
  const [typed, setTyped] = useState("");
  const valid = !value || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  const visible = active ? typed : !value ? "" : valid ? formatClock(toMinutes(value)) : value;
  return (
    <input
      aria-label={label}
      aria-invalid={!valid}
      className={`${inputClass} h-8 min-w-0 px-1.5 text-xs tabular-nums`}
      placeholder="—"
      value={visible}
      disabled={disabled}
      onFocus={() => {
        setTyped(visible);
        setActive(true);
      }}
      onBlur={() => setActive(false)}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
      onChange={(event) => {
        const next = event.target.value;
        const minutes = workbookPunch(next);
        setTyped(next);
        onChange(
          minutes === null
            ? ""
            : Number.isNaN(minutes)
              ? next
              : `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`,
        );
      }}
    />
  );
}

function AttendanceFields({
  value,
  change,
  id,
  current,
  recorded = false,
  fixedPay = false,
}: {
  value: FormState;
  change: (value: FormState) => void;
  id: string;
  current: boolean;
  recorded?: boolean;
  fixedPay?: boolean;
}) {
  return (
    <div className="grid gap-3">
      <label className="grid max-w-xs gap-1 text-sm">
        Shift type
        <select
          className={inputClass}
          id={`${id}-shift`}
          aria-label="Shift type"
          value={value.shift}
          onChange={(event) =>
            change({ ...value, shift: event.target.value as FormState["shift"] })
          }
        >
          <option value="auto">Detect from times</option>
          <option value="day">Day Shift</option>
          <option value="night">Night Shift</option>
        </select>
      </label>
      {value.shift === "night" && (
        <p className="text-sm text-muted-foreground">
          Select the date the shift starts. Morning checkout is on the following day. For a paid
          break, you can enter just the first check-in and final checkout.
        </p>
      )}
      {(value.mode === "times" || value.mode === "hours") && (
        <label className="grid max-w-xs gap-1 text-sm">
          Actual break (minutes)
          <input
            className={inputClass}
            inputMode="numeric"
            placeholder="Leave blank if unknown"
            value={value.breakMinutes}
            onChange={(event) => change({ ...value, breakMinutes: event.target.value })}
          />
        </label>
      )}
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
          {(fixedPay ? SHIFT_FIELDS : (Object.keys(FIELDS) as (keyof ManualPunches)[])).map(
            (key) => (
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
                    onChange={(next) =>
                      change({ ...value, times: { ...value.times, [key]: next } })
                    }
                  />
                )}
              </div>
            ),
          )}
        </div>
      )}
      {fixedPay && (value.mode === "times" || value.mode === "hours") && (
        <label className="grid max-w-xs gap-1 text-sm">
          Overtime hours for approval
          <input
            className={inputClass}
            inputMode="decimal"
            placeholder="0"
            value={value.overtime}
            onChange={(event) => change({ ...value, overtime: event.target.value })}
          />
          <span className="text-muted-foreground">
            Fixed pay covers {value.half ? 4 : 8} hours. Enter the actual punches.
          </span>
        </label>
      )}
      {!fixedPay && (value.mode === "hours" || (value.mode === "times" && recorded)) && (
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
  const { now, onSiteChange } = useSiteOffice();
  const permission = useManualAttendanceAccess(site.id);
  const canRecord = permission.isSuccess && permission.data;
  const cache = useQueryClient();
  const payroll = usePayrollAccess();
  const payrollScope = usePayrollScope();
  const canPreview = payroll.isSuccess && payroll.data.capabilities.includes("view");
  const yesterday = new Date(Date.parse(now.date) - 86_400_000).toISOString().slice(0, 10);
  const [date, setDate] = useState(yesterday);
  const [team, setTeam] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [issueCount, setIssueCount] = useState(0);
  const inProgress = useRef(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [defaults, setDefaults] = useState<FormState>(empty);
  const [edits, setEdits] = useState<Record<string, FormState>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [outcome, setOutcome] = useState<"warn" | "good" | "bad" | "neutral">("neutral");
  const [checked, setChecked] = useState<HistoricalAttendanceRow[]>([]);
  const [previewEmployee, setPreviewEmployee] = useState("");
  const current = date === now.date;
  const validDate = !!date && date <= now.date;
  const previewRow = checked.find((row) => row.employeeId === previewEmployee);
  const salaryPreview = useQuery({
    queryKey: [...payrollScope, "manual-day-preview", previewRow],
    queryFn: () =>
      previewManualDaySalary({
        data: { site: site.id, employeeId: previewRow!.employeeId, row: previewRow! },
      }),
    enabled: canRecord && canPreview && !!previewRow,
    retry: false,
    gcTime: 0,
  });
  const query = useQuery({
    queryKey: ["site-office", "manual", site.id, date],
    enabled: canRecord && validDate,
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
  const summaries = useMemo(() => {
    const result = new Map<string, ReturnType<typeof summarize>>();
    if (!query.data) return result;
    for (const person of query.data.employees) {
      if (!query.data.days.has(dayKey(person.id, date))) continue;
      result.set(
        person.id,
        summarize(person.id, site.id, date, query.data.days, query.data.calendar, now),
      );
    }
    return result;
  }, [query.data, site.id, date, now]);
  const list = query.data?.employees ?? [];
  const filtered = list.filter((person) => {
    const status = summaries.get(person.id)?.status ?? "unrecorded";
    return (
      (!team || person.teamId === team) &&
      `${person.name} ${person.code} ${person.staffType ?? ""} ${person.designation ?? ""}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()) &&
      (filter === "all" ||
        (filter === "late"
          ? Boolean(
              (summaries.get(person.id)?.lateMorning ?? 0) +
              (summaries.get(person.id)?.lateAfternoon ?? 0),
            )
          : status === filter || (filter === "holiday" && status === "rest_day")))
    );
  });
  const pageCount = Math.max(1, Math.ceil(filtered.length / REGISTER_PAGE_SIZE));
  const pageIndex = Math.min(page, pageCount - 1);
  const visible = filtered.slice(
    pageIndex * REGISTER_PAGE_SIZE,
    (pageIndex + 1) * REGISTER_PAGE_SIZE,
  );
  const editingPerson = list.find((person) => person.id === editing);
  const byId = new Map(list.map((person) => [person.id, person]));
  const counts = {
    unrecorded: list.length - summaries.size,
    present: [...summaries.values()].filter((day) => day.status === "present").length,
    late: [...summaries.values()].filter((day) => day.lateMorning + day.lateAfternoon > 0).length,
    half: [...summaries.values()].filter((day) => day.status === "half_day").length,
    absent: [...summaries.values()].filter((day) => day.status === "absent").length,
    leave: [...summaries.values()].filter((day) => day.status === "leave").length,
    holiday: [...summaries.values()].filter((day) => ["holiday", "rest_day"].includes(day.status))
      .length,
  };
  function clearDraft() {
    setSelected([]);
    setEdits({});
    setChecked([]);
    setDefaults(current ? currentEmpty : empty);
    setPreviewEmployee("");
    setIssueCount(0);
    setMessage("");
  }
  function changeDate(next: string) {
    if (
      !next ||
      next > now.date ||
      (dirty && !window.confirm("Discard changes before changing the attendance date?"))
    )
      return;
    clearDraft();
    setDate(next);
    setPage(0);
    setDefaults(next === now.date ? currentEmpty : empty);
  }
  function updateDraft(id: string, next: FormState) {
    setEdits((previous) => ({ ...previous, [id]: next }));
    setSelected((previous) => (previous.includes(id) ? previous : [...previous, id]));
    setChecked([]);
  }
  function selectRows(scope: typeof visible) {
    setSelected((previous) => [
      ...new Set([
        ...previous,
        ...scope.filter(({ id }) => !summaries.has(id)).map(({ id }) => id),
      ]),
    ]);
    setChecked([]);
  }
  const picked = useMemo(() => new Set(selected), [selected]);
  const dirty = selected.length > 0 || (defaults !== empty && defaults !== currentEmpty);
  useEffect(
    () =>
      onSiteChange(
        () => !busy && (!dirty || window.confirm("Discard changes before switching sites?")),
      ),
    [busy, dirty, onSiteChange],
  );
  useBlocker({
    shouldBlockFn: () => dirty && !window.confirm("Discard the unsaved attendance entries?"),
    enableBeforeUnload: dirty,
  });

  const policy = query.data ? rulesForDate(query.data.calendar.versions, date).policy : null;

  async function review(save: boolean) {
    if (!canRecord || inProgress.current || busy || !selected.length || !policy) return;
    inProgress.current = true;
    setBusy(true);
    setIssueCount(0);
    setMessage("");
    setOutcome("neutral");
    try {
      if (!save) setChecked([]);
      const rows = save
        ? checked
        : selected.map((id) => {
            try {
              return draftRow(
                id,
                date,
                edits[id] ?? defaults,
                policy,
                workPolicyOn(query.data?.calendar.workPolicies, id, date),
              );
            } catch (error) {
              const name = byId.get(id)?.name ?? "Employee";
              throw new Error(
                `${name}. ${error instanceof Error ? error.message : "Check the entry."}`,
              );
            }
          });
      if (!rows.length) return;
      const result = await submitManualAttendance(site.id, date, rows, !save);
      if (!save && Array.isArray(result)) {
        const issues = result.flatMap((reason, index) =>
          reason
            ? [`${byId.get(rows[index]?.employeeId ?? "")?.name ?? "Employee"}. ${reason}`]
            : [],
        );
        if (issues.length) {
          setIssueCount(issues.length);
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
      setIssueCount(1);
      setOutcome("bad");
      setMessage(friendlyError(error));
    } finally {
      inProgress.current = false;
      setBusy(false);
    }
  }

  if (!canRecord)
    return (
      <div className="page-flow">
        <PageTitle title="Manual attendance" description={site.name} />
        {permission.isPending ? (
          <p role="status">Checking Manual Attendance permission…</p>
        ) : permission.isError ? (
          <Notice tone="bad">
            Could not check Manual Attendance permission.
            <Button variant="ghost" onClick={() => void permission.refetch()}>
              Retry
            </Button>
          </Notice>
        ) : (
          <Notice tone="neutral">{MANUAL_ATTENDANCE_RESTRICTION}</Notice>
        )}
      </div>
    );
  const defaultShift = defaults.shift === "night" ? "night" : "day";
  const standardClock = (clock: string) =>
    `${String(Math.floor(toMinutes(clock) / 60) % 24).padStart(2, "0")}:${String(toMinutes(clock) % 60).padStart(2, "0")}`;
  const standardTimes = (schedule: Policy) => ({
    mi: standardClock(schedule.morningStart),
    mo: schedule.breakPaid ? "" : standardClock(schedule.morningEnd),
    ai: schedule.breakPaid ? "" : standardClock(schedule.afternoonStart),
    fo: standardClock(schedule.regularEnd),
    oi: "",
    oo: "",
  });

  return (
    <div className="page-flow mx-auto max-w-7xl">
      <PageTitle
        title="Manual attendance"
        description={`${site.name} · Enter attendance, review it, then save. Entries are recorded as manual.`}
      >
        <Button asChild variant="outline">
          <Link to="/site-office/attendance">Live attendance</Link>
        </Button>
      </PageTitle>
      <fieldset className="workspace-card grid gap-3 sm:grid-cols-2 lg:grid-cols-4" disabled={busy}>
        <label className="grid gap-1 text-sm">
          Attendance date
          <input
            type="date"
            className={inputClass}
            value={date}
            max={now.date}
            onChange={(event) => changeDate(event.target.value)}
          />
        </label>
        <label className="grid gap-1 text-sm">
          Team
          <select
            className={inputClass}
            value={team}
            onChange={(event) => {
              setTeam(event.target.value);
              setPage(0);
            }}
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
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(0);
            }}
            placeholder="Name or code"
          />
        </label>
        <label className="grid gap-1 text-sm">
          Attendance status
          <select
            className={inputClass}
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
              setPage(0);
            }}
          >
            <option value="all">All statuses</option>
            <option value="unrecorded">Not recorded</option>
            <option value="present">Present</option>
            <option value="late">Late</option>
            <option value="half_day">Half day</option>
            <option value="absent">Absent</option>
            <option value="leave">Leave</option>
            <option value="holiday">Holiday or rest day</option>
            <option value="incomplete">Incomplete</option>
          </select>
        </label>
        <div className="flex flex-wrap gap-2 sm:col-span-full">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              changeDate(new Date(Date.parse(date) - 86400000).toISOString().slice(0, 10))
            }
          >
            Previous day
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={current}
            onClick={() =>
              changeDate(new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10))
            }
          >
            Next day
          </Button>
          <Button variant="outline" size="sm" onClick={() => changeDate(now.date)}>
            Today
          </Button>
        </div>
      </fieldset>
      {!validDate && <p className="text-sm">Choose today or an earlier date.</p>}
      {current && (
        <p className="text-sm text-muted-foreground">
          Enter completed shift times or approved leave for today.
        </p>
      )}
      {query.isError && <p role="alert">{query.error.message}</p>}
      {query.isFetching && <p role="status">Loading attendance…</p>}
      {query.data && (
        <>
          <p className="text-sm text-muted-foreground" aria-label="Attendance totals">
            {list.length} eligible · {counts.present} present · {counts.late} late · {counts.half}{" "}
            half day · {counts.absent} absent · {counts.leave} on leave · {counts.holiday} off ·{" "}
            {counts.unrecorded} not recorded
          </p>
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
              {policy && !current && (
                <Button
                  className="w-fit"
                  variant="outline"
                  onClick={() => {
                    const mode = "times" as const;
                    const shift = defaultShift;
                    setDefaults({
                      ...defaults,
                      shift,
                      mode,
                      times: standardTimes(shiftPolicy(policy, shift)),
                    });
                    setEdits((before) => {
                      const next = { ...before };
                      for (const id of selected) {
                        const worker = workPolicyOn(query.data?.calendar.workPolicies, id, date);
                        if (
                          (worker?.method !== "fixed" && worker?.method !== "fixed_pay") ||
                          before[id]
                        )
                          continue;
                        next[id] = {
                          ...defaults,
                          shift,
                          mode,
                          times: standardTimes(employeeShiftPolicy(policy, shift, worker)),
                        };
                      }
                      return next;
                    });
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
            <div className="flex flex-wrap items-center gap-2">
              <Button
                disabled={busy || !visible.some(({ id }) => !summaries.has(id))}
                variant="outline"
                onClick={() => selectRows(visible)}
              >
                Select this page
              </Button>
              <Button
                disabled={busy || !filtered.some(({ id }) => !summaries.has(id))}
                variant="outline"
                onClick={() => selectRows(filtered)}
              >
                Select matching employees
              </Button>
              <span className="text-sm">{filtered.length} matching employees</span>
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
            {visible.map((person) => {
              const existing = query.data.days.get(dayKey(person.id, date));
              const summary = summaries.get(person.id);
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
                      {[person.name, person.code, person.staffType, person.designation]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </label>
                  <span className="register-cell break-words text-xs">
                    {teamName ?? "Unassigned"}
                  </span>
                  {SHIFT_FIELDS.map((key) => (
                    <span key={key} className="register-cell min-w-0 text-xs tabular-nums">
                      {selectedValues?.mode === "times" ? (
                        <RegisterTime
                          value={selectedValues.times[key]}
                          label={`${FIELDS[key]} for ${person.name}`}
                          disabled={busy}
                          onChange={(value) =>
                            updateDraft(person.id, {
                              ...selectedValues,
                              times: { ...selectedValues.times, [key]: value },
                            })
                          }
                        />
                      ) : (
                        formatClock(summary?.events[key] ?? null)
                      )}
                    </span>
                  ))}
                  <span className="register-cell text-xs tabular-nums">
                    {summary ? formatDuration(summary.worked) : "—"}
                  </span>
                  <span className="register-cell text-xs">
                    {selectedValues ? (
                      <select
                        aria-label={`Attendance status for ${person.name}`}
                        className={`${inputClass} h-9 min-w-0 px-1.5 text-xs`}
                        value={selectedValues.half ? "half" : selectedValues.mode}
                        disabled={busy}
                        onChange={(event) => {
                          const value = event.target.value;
                          updateDraft(person.id, {
                            ...selectedValues,
                            mode:
                              value === "half"
                                ? current
                                  ? "times"
                                  : "hours"
                                : (value as FormState["mode"]),
                            half: value === "half",
                          });
                        }}
                      >
                        <option value="times">Shift times</option>
                        {!current && <option value="hours">Working hours</option>}
                        <option value="half">Half day</option>
                        {!current && <option value="absent">Absent</option>}
                        <option value="leave">Leave</option>
                      </select>
                    ) : (
                      status
                    )}
                  </span>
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
                  ) : (
                    <div className="col-span-full flex flex-wrap items-center justify-between gap-2">
                      <Pill>{status}</Pill>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        aria-label={`Edit attendance for ${person.name}`}
                        onClick={() => setEditing(person.id)}
                      >
                        Edit entry
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
            {pageCount > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <Button
                  variant="outline"
                  disabled={!pageIndex}
                  onClick={() => setPage(pageIndex - 1)}
                >
                  Previous employees
                </Button>
                <span>
                  Page {pageIndex + 1} of {pageCount}
                </span>
                <Button
                  variant="outline"
                  disabled={pageIndex === pageCount - 1}
                  onClick={() => setPage(pageIndex + 1)}
                >
                  Next employees
                </Button>
              </div>
            )}
            {filtered.length === 0 && <p className="text-sm">No matching employees.</p>}
          </section>
          {editingPerson && (
            <Sheet
              open
              onOpenChange={(open) => {
                if (!open) setEditing(null);
              }}
            >
              <SheetContent className="h-dvh max-h-dvh w-full sm:w-3/4 sm:max-w-xl">
                <SheetTitle>{editingPerson.name}</SheetTitle>
                <SheetDescription>
                  {editingPerson.code} · {date}
                </SheetDescription>
                <fieldset className="mt-4 grid gap-3" disabled={busy}>
                  <AttendanceFields
                    value={edits[editingPerson.id] ?? defaults}
                    id={editingPerson.id}
                    fixedPay={
                      workPolicyOn(query.data?.calendar.workPolicies, editingPerson.id, date)
                        ?.method === "fixed_pay"
                    }
                    recorded={
                      workPolicyOn(query.data?.calendar.workPolicies, editingPerson.id, date)
                        ?.method === "recorded"
                    }
                    current={current}
                    change={(next) => updateDraft(editingPerson.id, next)}
                  />
                </fieldset>
                <Button className="mt-4" onClick={() => setEditing(null)}>
                  Done
                </Button>
              </SheetContent>
            </Sheet>
          )}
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
                    {employee?.name} ·{" "}
                    {s.shiftType === "night"
                      ? "Night Shift · "
                      : s.shiftType === "day"
                        ? "Day Shift · "
                        : ""}
                    {STATUS_TEXT[s.status]} ·{" "}
                    {s.actualWorkMinutes === null
                      ? "Actual hours not fully recorded"
                      : `${formatDuration(s.worked)} worked`}{" "}
                    ·{" "}
                    {s.regularPayableMinutes !== undefined &&
                      `${formatDuration(s.regularPayableMinutes)} regular payable · `}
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
          <div className="attendance-action sticky bottom-16 z-20 flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 shadow-sm lg:bottom-2">
            <p className="w-full text-sm lg:w-auto lg:flex-1">
              {selected.length} selected · {selected.length} unsaved · {issueCount} issues
            </p>
            {dirty && (
              <Button variant="ghost" disabled={busy} onClick={clearDraft}>
                Discard changes
              </Button>
            )}
            <Button
              disabled={busy || selected.length === 0}
              variant="outline"
              onClick={() => void review(false)}
            >
              Review entries
            </Button>
            <Button disabled={busy || checked.length === 0} onClick={() => void review(true)}>
              Save manual attendance
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
