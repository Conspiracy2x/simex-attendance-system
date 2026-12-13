import {
  MANUAL_ATTENDANCE_RESTRICTION,
  useManualAttendanceAccess,
} from "@/components/site-office/manual-attendance-access";
import { OfficeAttendanceImport } from "./attendance-import";
import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useBlocker } from "@tanstack/react-router";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";

import { useSiteOffice } from "@/components/site-office/context";
import { TimeField } from "@/components/site-office/time-field";
import {
  AttendanceTotals,
  Empty,
  inputClass,
  Notice,
  PageTitle,
  Stat,
} from "@/components/site-office/ui";
import { Button } from "@/components/ui/button";
import { formatClock, formatDuration, toMinutes } from "@/lib/attendance-rules";
import {
  getOfficeRoster,
  OFFICE_STATUS,
  officeSchedule,
  officeStatus,
  officeTimePreview,
  writeOfficeAttendance,
  type OfficeEntry,
  type OfficePerson,
  type OfficeStatus,
} from "@/lib/head-office";
import {
  fetchCalendar,
  friendlyError,
  refreshAttendance,
  soKeys,
  type Site,
} from "@/lib/site-office";

const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const rosterKey = (site: string, date: string) => ["head-office", site, date];

function entryFor(person: OfficePerson): OfficeEntry {
  const saved = person.attendance;
  return {
    employeeId: person.id,
    expectedAt: saved?.updatedAt ?? null,
    status: saved?.status ?? "present",
    checkIn: saved?.office.checkIn ?? null,
    checkout: saved?.office.checkout ?? null,
    breakMinutes: saved?.office.breakMinutes ?? null,
    remarks: "",
  };
}

export function OfficeTime({
  label,
  value,
  placeholder,
  change,
  optional = false,
}: {
  label: string;
  value: number | null;
  placeholder: number;
  change: (value: number | null) => void;
  optional?: boolean;
}) {
  return (
    <div className="grid gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      {value === null ? (
        <Button type="button" variant="outline" onClick={() => change(placeholder)}>
          Set {label.toLowerCase()}
        </Button>
      ) : (
        <>
          <TimeField
            id={label.replaceAll(" ", "-")}
            label={label}
            value={clock(value)}
            onChange={(next) => change(toMinutes(next))}
          />
          {optional && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="justify-self-start"
              onClick={() => change(null)}
            >
              Clear {label.toLowerCase()}
            </Button>
          )}
        </>
      )}
    </div>
  );
}

export function OfficeAttendanceView({
  site,
  dashboard = false,
  open,
}: {
  site: Site;
  dashboard?: boolean;
  open: (view: "attendance" | "settings" | "reports" | "daily", date?: string) => void;
}) {
  const { now, isAdmin } = useSiteOffice();
  const permission = useManualAttendanceAccess(site.id);
  const canRecord = permission.isSuccess && permission.data;
  const importPanel = useRef<HTMLDetailsElement>(null);
  const [chosenDate, setChosenDate] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<OfficeEntry | null>(null);
  const [bulk, setBulk] = useState<OfficeStatus | "standard" | null>(null);
  const [reason, setReason] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, OfficeEntry>>({});
  const [review, setReview] = useState(false);
  const saveLock = useRef(false);
  const draftCount = Object.keys(drafts).length;
  const hasChanges = draftCount > 0 || editing !== null || bulk !== null;
  useBlocker({
    shouldBlockFn: () =>
      hasChanges && !window.confirm("Leave this register and discard unsaved attendance changes?"),
    enableBeforeUnload: hasChanges,
  });
  const date = chosenDate || now.date;
  const cache = useQueryClient();
  const roster = useQuery({
    queryKey: rosterKey(site.id, date),
    queryFn: () => getOfficeRoster(site.id, date),
  });
  const calendar = useQuery({
    queryKey: soKeys.calendar(site.id, date, date),
    queryFn: () => fetchCalendar(site.id, date, date),
  });
  const schedule = officeSchedule(calendar.data?.versions ?? [], date);
  const mutation = useMutation({
    mutationFn: ({ entries, remove }: { entries: OfficeEntry[]; remove?: boolean }) =>
      writeOfficeAttendance(site.id, date, entries, remove),
    onSuccess: async (_, { entries, remove }) => {
      setNotice(
        `${remove ? "Removed" : "Saved"} ${entries.length} attendance ${entries.length === 1 ? "entry" : "entries"}.`,
      );
      setEditing(null);
      setDrafts((current) =>
        Object.fromEntries(
          Object.entries(current).filter(
            ([id]) => !entries.some(({ employeeId }) => employeeId === id),
          ),
        ),
      );
      setReview(false);
      setSelected([]);
      setBulk(null);
      setConfirmDelete(false);
      setReason("");
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["head-office", site.id] }),
        cache.invalidateQueries({ queryKey: ["payroll"] }),
        refreshAttendance(cache),
      ]);
    },
    onError: (error) => setNotice(friendlyError(error)),
    onSettled: () => {
      saveLock.current = false;
    },
  });
  function save(entries: OfficeEntry[], remove = false) {
    if (!canRecord) return;
    if (saveLock.current) return;
    saveLock.current = true;
    setNotice("");
    mutation.reset();
    mutation.mutate({ entries, remove });
  }
  function reset(date: string) {
    if (hasChanges && !window.confirm("Change the date and discard unsaved attendance changes?"))
      return;
    setChosenDate(date);
    setDrafts({});
    setReview(false);
    setPage(0);
    setSelected([]);
    setEditing(null);
    setBulk(null);
    setNotice("");
  }
  function shiftDate(days: number) {
    const target = new Date(`${date}T00:00:00Z`);
    target.setUTCDate(target.getUTCDate() + days);
    const next = target.toISOString().slice(0, 10);
    if (next <= now.date) reset(next);
  }
  const people = roster.data ?? [];
  const eligibleForStandard = !!schedule && (date < now.date || schedule.end <= now.minutes);
  const present = people.filter(
    (p) => p.attendance?.status === "present" || p.attendance?.status === "half_day",
  ).length;
  const absent = people.filter((p) => p.attendance?.status === "absent").length;
  const late = people.filter((p) => (p.attendance?.office.lateMinutes ?? 0) > 0).length;
  const onLeave = people.filter((p) => p.attendance?.status === "leave").length;
  const attention = people.filter(
    (p) =>
      !p.attendance || (p.attendance.status === "present" && p.attendance.office.checkout === null),
  ).length;
  const minutes = people.reduce(
    (sum, p) =>
      sum +
      (p.attendance ? p.attendance.regular + p.attendance.additional + p.attendance.overtime : 0),
    0,
  );
  const filtered = people.filter((p) => {
    if (!`${p.name} ${p.code}`.toLowerCase().includes(search.trim().toLowerCase())) return false;
    if (filter === "attention")
      return (
        !p.attendance ||
        (p.attendance.status === "present" && p.attendance.office.checkout === null)
      );
    if (filter === "missing") return !p.attendance;
    if (filter === "late") return (p.attendance?.office.lateMinutes ?? 0) > 0;
    return !filter || p.attendance?.status === filter;
  });
  const lastPage = Math.max(0, Math.ceil(filtered.length / 25) - 1);
  const pageIndex = Math.min(page, lastPage);
  const visible = filtered.slice(pageIndex * 25, (pageIndex + 1) * 25);
  const preview = editing && schedule ? officeTimePreview(editing, schedule) : null;
  const personBeingEdited = people.find(({ id }) => id === editing?.employeeId);
  const checked = new Set(selected);
  const unrecorded = people.filter((person) => !person.attendance).length;
  const issues = new Map(
    Object.values(drafts).flatMap((entry) => {
      const work = entry.status === "present" || entry.status === "half_day";
      const needsReason = date < now.date || entry.expectedAt !== null;
      const breakMinutes = entry.breakMinutes ?? schedule?.breakMinutes ?? 0;
      let issue = "";
      if (needsReason && entry.remarks.trim().length < 5)
        issue = "Enter a reason of at least five characters.";
      else if (
        work &&
        (entry.checkIn === null ||
          (entry.checkout === null && (date < now.date || entry.status === "half_day")))
      )
        issue = "Enter the required check-in and checkout times.";
      else if (
        work &&
        entry.checkIn !== null &&
        entry.checkout !== null &&
        entry.checkout - entry.checkIn <= breakMinutes
      )
        issue = "Checkout must be after check-in and the break must be shorter than the shift.";
      else if (
        work &&
        date === now.date &&
        Math.max(entry.checkIn ?? 0, entry.checkout ?? 0) > now.minutes
      )
        issue = "Use times that have already occurred today.";
      return issue ? [[entry.employeeId, issue] as const] : [];
    }),
  );

  function stage(entries: OfficeEntry[]) {
    if (!canRecord) return;
    setDrafts((current) => ({
      ...current,
      ...Object.fromEntries(entries.map((entry) => [entry.employeeId, entry])),
    }));
    setReview(false);
    setNotice("");
  }

  if (roster.isPending || calendar.isPending) return <PanelLoading />;
  if (roster.isError || calendar.isError)
    return <PanelError onRetry={() => void Promise.all([roster.refetch(), calendar.refetch()])} />;

  return (
    <div className="page-flow">
      <PageTitle
        title={dashboard ? "Head Office dashboard" : "Office attendance"}
        description={
          dashboard
            ? "Today’s attendance at a glance."
            : "Record a check-in, review a day, or update several employees together."
        }
      >
        {dashboard ? (
          <Button onClick={() => open("attendance")}>
            {canRecord ? "Record or correct attendance" : "View office attendance"}
          </Button>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1 text-sm">
              Attendance date
              <input
                className={inputClass}
                type="date"
                value={date}
                max={now.date}
                disabled={mutation.isPending}
                onChange={(event) => {
                  if (event.target.value) reset(event.target.value);
                }}
              />
            </label>
            <Button
              variant="outline"
              disabled={mutation.isPending}
              aria-label="Previous date"
              onClick={() => shiftDate(-1)}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={date === now.date || mutation.isPending}
              aria-label="Next date"
              onClick={() => shiftDate(1)}
            >
              Next
            </Button>
            <Button
              variant="outline"
              disabled={date === now.date || mutation.isPending}
              onClick={() => reset(now.date)}
            >
              Today
            </Button>
          </div>
        )}
      </PageTitle>
      <AttendanceTotals
        employees={people.length}
        present={present}
        absent={absent}
        late={late}
        leave={onLeave}
        unrecorded={unrecorded}
      />
      {!schedule && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3 text-sm">
          <p>Set an effective office schedule before recording attendance for this date.</p>
          {isAdmin && (
            <Button variant="outline" onClick={() => open("settings")}>
              Office settings
            </Button>
          )}
        </div>
      )}
      {dashboard ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Stat label="Worked today" value={formatDuration(minutes)} />
            <Stat
              label="Needs attention"
              value={attention}
              hint="Not recorded or waiting for checkout"
            />
          </div>
          <Button className="justify-self-start" variant="outline" onClick={() => open("reports")}>
            Open reports and Excel downloads
          </Button>
        </>
      ) : (
        <>
          {permission.isPending && <p role="status">Checking Manual Attendance permission…</p>}
          {permission.isError && (
            <Notice tone="bad">
              Could not check Manual Attendance permission.
              <Button variant="ghost" onClick={() => void permission.refetch()}>
                Retry
              </Button>
            </Notice>
          )}
          {permission.isSuccess && !canRecord && (
            <Notice tone="neutral">{MANUAL_ATTENDANCE_RESTRICTION}</Notice>
          )}
          <div className="flex flex-wrap gap-2">
            {canRecord && (
              <Button
                variant="outline"
                disabled={hasChanges || mutation.isPending}
                onClick={() => {
                  if (importPanel.current) {
                    importPanel.current.open = true;
                    importPanel.current.scrollIntoView({ block: "start" });
                    importPanel.current.querySelector("summary")?.focus({ preventScroll: true });
                  }
                }}
              >
                Import Excel
              </Button>
            )}
            <Button variant="outline" onClick={() => open("daily", date)}>
              Download Excel
            </Button>
          </div>
          {canRecord && (
            <details ref={importPanel} className="scroll-mt-24 rounded-lg border bg-card p-3">
              <summary className="cursor-pointer py-1 font-medium">
                Import attendance from Excel
              </summary>
              <OfficeAttendanceImport
                key={date}
                site={site.id}
                date={date}
                today={now}
                roster={people}
                schedule={schedule}
                disabled={mutation.isPending || hasChanges}
              />
            </details>
          )}
          <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_12rem]">
            <input
              className={`${inputClass} min-w-0 flex-1`}
              aria-label="Search employees"
              placeholder="Search name or employee ID"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(0);
              }}
            />
            <select
              aria-label="Filter attendance"
              className={inputClass}
              value={filter}
              onChange={(event) => {
                setFilter(event.target.value);
                setPage(0);
              }}
            >
              <option value="">All employees</option>
              <option value="attention">Needs attention</option>
              <option value="missing">Not recorded</option>
              <option value="late">Late</option>
              {Object.entries(OFFICE_STATUS).map(([value, title]) => (
                <option key={value} value={value}>
                  {title}
                </option>
              ))}
            </select>
          </div>
          {canRecord && schedule && (
            <div className="workspace-card grid gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setSelected([...new Set([...selected, ...visible.map((p) => p.id)])])
                  }
                >
                  Select this page
                </Button>
                {filtered.length > visible.length && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setSelected(filtered.map((p) => p.id))}
                  >
                    Select all {filtered.length} matching
                  </Button>
                )}
                {checked.size > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setSelected([]);
                      setBulk(null);
                    }}
                  >
                    Clear selection
                  </Button>
                )}
                <span className="text-sm">{checked.size} selected</span>
                {checked.size > 0 && (
                  <>
                    <Button variant="outline" size="sm" onClick={() => setBulk("present")}>
                      Mark present
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setBulk("absent")}>
                      Mark absent
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setBulk("leave")}>
                      Mark leave
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!eligibleForStandard}
                      onClick={() => setBulk("standard")}
                    >
                      Apply office times
                    </Button>
                  </>
                )}
              </div>
              {bulk && (
                <div className="grid gap-2 border-t pt-3">
                  <p className="text-sm">
                    {bulk === "standard"
                      ? `Apply ${formatClock(schedule.start)}–${formatClock(schedule.end)} to the selected employees?`
                      : `Mark selected employees ${OFFICE_STATUS[bulk].toLowerCase()}?`}
                  </p>
                  <input
                    className={inputClass}
                    aria-label="Bulk entry remarks"
                    placeholder="Reason for changes or historical entries"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      disabled={mutation.isPending}
                      onClick={() => {
                        const status = bulk === "standard" ? "present" : bulk;
                        stage(
                          people
                            .filter((person) => checked.has(person.id))
                            .map((person) => ({
                              ...(drafts[person.id] ?? entryFor(person)),
                              status,
                              remarks: reason,
                              checkIn:
                                status === "present"
                                  ? bulk === "standard" || date < now.date
                                    ? schedule.start
                                    : now.minutes
                                  : null,
                              checkout:
                                status === "present" && (date < now.date || bulk === "standard")
                                  ? schedule.end
                                  : null,
                              breakMinutes: null,
                            })),
                        );
                        setBulk(null);
                        setReason("");
                      }}
                    >
                      Review bulk changes
                    </Button>
                    <Button variant="ghost" onClick={() => setBulk(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
          {notice && (
            <Notice tone={mutation.isError ? "bad" : mutation.isSuccess ? "good" : "neutral"}>
              {notice}
            </Notice>
          )}
          {!filtered.length && (
            <Empty title="No employees found">
              <p>Add an employee or change the date and filters.</p>
            </Empty>
          )}
          <div className="min-w-0 overflow-hidden rounded-lg border bg-card">
            <div className="hidden grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] gap-3 border-b bg-muted px-3 py-2 text-xs font-semibold xl:grid">
              <span>Employee</span>
              <span>Status</span>
              <span>Check-in</span>
              <span>Checkout</span>
              <span>Worked</span>
              <span>Details</span>
            </div>
            {visible.map((person) => {
              const saved = person.attendance;
              const draft = drafts[person.id];
              const entry = draft ?? entryFor(person);
              const showTimes = entry.status === "present" || entry.status === "half_day";
              const canEdit = canRecord && !!schedule && !mutation.isPending;
              return (
                <article
                  key={person.id}
                  className="grid min-w-0 gap-2 border-b p-3 last:border-0 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] xl:items-center"
                >
                  <label className="flex min-h-10 min-w-0 items-center gap-2">
                    <input
                      type="checkbox"
                      disabled={!canEdit}
                      checked={checked.has(person.id)}
                      aria-label={`Select ${person.name}`}
                      onChange={(event) =>
                        setSelected((current) =>
                          event.target.checked
                            ? [...current, person.id]
                            : current.filter((id) => id !== person.id),
                        )
                      }
                    />
                    <span className="min-w-0 break-words text-sm">
                      <strong>{person.name}</strong>
                      <span className="block text-xs text-muted-foreground">
                        {person.code}
                        {draft ? " · Unsaved" : ""}
                      </span>
                    </span>
                  </label>
                  <div className="hidden xl:block">
                    <select
                      className={inputClass}
                      value={draft || saved ? entry.status : ""}
                      disabled={!canEdit}
                      aria-label={`Status for ${person.name}`}
                      onChange={(event) => {
                        const status = event.target.value as OfficeStatus;
                        const work = status === "present" || status === "half_day";
                        stage([
                          {
                            ...entry,
                            status,
                            checkIn: work ? entry.checkIn : null,
                            checkout: work ? entry.checkout : null,
                            breakMinutes: work ? entry.breakMinutes : null,
                          },
                        ]);
                      }}
                    >
                      <option value="" disabled>
                        Not recorded
                      </option>
                      {Object.entries(OFFICE_STATUS).map(([value, title]) => (
                        <option key={value} value={value}>
                          {title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="text-sm xl:hidden">
                    {draft
                      ? OFFICE_STATUS[draft.status]
                      : saved
                        ? officeStatus(saved)
                        : "Not recorded"}
                  </p>
                  {(["checkIn", "checkout"] as const).map((field) => (
                    <div className="hidden min-w-0 xl:block" key={field}>
                      {canEdit && showTimes && entry[field] !== null ? (
                        <TimeField
                          id={`office-${person.id}-${field}`}
                          label={`${field === "checkIn" ? "Check-in" : "Checkout"} for ${person.name}`}
                          value={clock(entry[field])}
                          onChange={(next) => stage([{ ...entry, [field]: toMinutes(next) }])}
                        />
                      ) : (
                        <span className="text-sm text-muted-foreground">
                          {formatClock(entry[field])}
                        </span>
                      )}
                    </div>
                  ))}
                  <p className="text-sm text-muted-foreground xl:hidden">
                    {formatClock(entry.checkIn)} · {formatClock(entry.checkout)}
                  </p>
                  <div className="text-sm">
                    {saved
                      ? formatDuration(saved.regular + saved.additional + saved.overtime)
                      : "—"}
                    {!!saved?.office.lateMinutes && (
                      <span className="block text-xs text-muted-foreground">
                        {formatDuration(saved.office.lateMinutes)} late
                      </span>
                    )}
                  </div>
                  <Button
                    className="w-fit"
                    size="sm"
                    variant="outline"
                    disabled={!canEdit}
                    onClick={() => {
                      setEditing(entry);
                      setConfirmDelete(false);
                    }}
                  >
                    {saved || draft ? "Edit attendance" : "Record"}
                  </Button>
                </article>
              );
            })}
          </div>
          {lastPage > 0 && (
            <div className="flex items-center justify-between gap-2 text-sm">
              <Button
                variant="outline"
                disabled={!pageIndex}
                onClick={() => setPage(pageIndex - 1)}
              >
                Previous
              </Button>
              <span>
                Page {pageIndex + 1} of {lastPage + 1}
              </span>
              <Button
                variant="outline"
                disabled={pageIndex === lastPage}
                onClick={() => setPage(pageIndex + 1)}
              >
                Next
              </Button>
            </div>
          )}
          {draftCount > 0 && (
            <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 shadow-sm">
              <span className="mr-auto text-sm">
                {draftCount} unsaved · {issues.size} to fix
              </span>
              <Button
                variant="outline"
                disabled={mutation.isPending}
                onClick={() => {
                  if (window.confirm("Discard unsaved attendance changes?")) setDrafts({});
                }}
              >
                Discard
              </Button>
              <Button disabled={mutation.isPending} onClick={() => setReview(true)}>
                Review entries
              </Button>
            </div>
          )}
          <Sheet
            open={canRecord && review}
            onOpenChange={(open) => {
              if (!mutation.isPending) setReview(open);
            }}
          >
            <SheetContent className="h-dvh max-h-dvh w-full space-y-3 sm:max-w-xl">
              <SheetTitle>Review office attendance</SheetTitle>
              <SheetDescription>
                {date} · {draftCount} changes
              </SheetDescription>
              <ul className="divide-y rounded-md border">
                {Object.values(drafts).map((entry) => (
                  <li key={entry.employeeId} className="p-3 text-sm">
                    <strong>{people.find(({ id }) => id === entry.employeeId)?.name}</strong>
                    <p>
                      {OFFICE_STATUS[entry.status]} · {formatClock(entry.checkIn)} ·{" "}
                      {formatClock(entry.checkout)}
                    </p>
                    {issues.has(entry.employeeId) && (
                      <p className="text-destructive">{issues.get(entry.employeeId)}</p>
                    )}
                  </li>
                ))}
              </ul>
              {notice && mutation.isError && <Notice tone="bad">{notice}</Notice>}
              <Button
                disabled={
                  !canRecord ||
                  !!issues.size ||
                  !draftCount ||
                  draftCount > 1000 ||
                  mutation.isPending
                }
                onClick={() => save(Object.values(drafts))}
              >
                {mutation.isPending ? "Saving…" : "Save attendance"}
              </Button>
              {draftCount > 1000 && <p className="text-sm">Save up to 1,000 entries per review.</p>}
            </SheetContent>
          </Sheet>
          {canRecord && editing && schedule && personBeingEdited && (
            <Sheet
              open
              onOpenChange={(open) => {
                if (!open && !mutation.isPending) setEditing(null);
              }}
            >
              <SheetContent className="h-dvh max-h-dvh w-full space-y-3 sm:max-w-xl">
                <SheetTitle>{personBeingEdited.name}</SheetTitle>
                <SheetDescription>
                  {personBeingEdited.code} · {date}
                </SheetDescription>
                <div className="grid min-w-0 gap-3 border-t pt-3">
                  {notice && mutation.isError && <Notice tone="bad">{notice}</Notice>}
                  <label className="grid gap-1 text-sm">
                    Status
                    <select
                      className={inputClass}
                      value={editing.status}
                      onChange={(event) =>
                        setEditing({ ...editing, status: event.target.value as OfficeStatus })
                      }
                    >
                      {Object.entries(OFFICE_STATUS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {(editing.status === "present" || editing.status === "half_day") && (
                    <div className="grid gap-3 md:grid-cols-3">
                      <OfficeTime
                        label="Check-in"
                        value={editing.checkIn}
                        placeholder={date === now.date ? now.minutes : schedule.start}
                        change={(checkIn) => setEditing({ ...editing, checkIn })}
                      />
                      <OfficeTime
                        label="Checkout"
                        value={editing.checkout}
                        placeholder={date === now.date ? now.minutes : schedule.end}
                        change={(checkout) => setEditing({ ...editing, checkout })}
                        optional
                      />
                      <label className="grid gap-1 self-start text-sm">
                        Break (minutes)
                        <input
                          className={inputClass}
                          type="number"
                          min={0}
                          max={1439}
                          value={editing.breakMinutes ?? ""}
                          placeholder={String(schedule.breakMinutes)}
                          onChange={(event) =>
                            setEditing({
                              ...editing,
                              breakMinutes:
                                event.target.value === "" ? null : Number(event.target.value),
                            })
                          }
                        />
                      </label>
                    </div>
                  )}
                  {preview && (
                    <p className="rounded-md border p-2 text-sm">
                      {preview.worked === null
                        ? "Waiting for checkout"
                        : `${formatDuration(preview.regular!)} regular · ${formatDuration(preview.additional!)} additional · ${formatDuration(preview.overtime!)} overtime`}
                      {preview.late > 0 && ` · ${formatDuration(preview.late)} late`}
                      {!!preview.early && ` · ${formatDuration(preview.early)} early`}
                    </p>
                  )}
                  {personBeingEdited.attendance && (
                    <p className="text-sm text-muted-foreground">
                      {formatDuration(personBeingEdited.attendance.regular)} regular ·{" "}
                      {formatDuration(personBeingEdited.attendance.additional)} additional ·{" "}
                      {formatDuration(personBeingEdited.attendance.overtime)} overtime ·{" "}
                      {formatDuration(personBeingEdited.attendance.office.earlyMinutes)} early
                      {personBeingEdited.attendance.remarks
                        ? ` · Previous remarks: ${personBeingEdited.attendance.remarks}`
                        : ""}
                    </p>
                  )}
                  <label className="grid gap-1 text-sm">
                    Remarks or reason for change
                    <textarea
                      className={inputClass}
                      value={editing.remarks}
                      maxLength={500}
                      onChange={(event) => setEditing({ ...editing, remarks: event.target.value })}
                    />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      disabled={mutation.isPending}
                      onClick={() => {
                        const work = editing.status === "present" || editing.status === "half_day";
                        stage([
                          work
                            ? editing
                            : { ...editing, checkIn: null, checkout: null, breakMinutes: null },
                        ]);
                        setEditing(null);
                      }}
                    >
                      Keep changes
                    </Button>
                    <Button variant="ghost" onClick={() => setEditing(null)}>
                      Cancel
                    </Button>
                    {isAdmin &&
                      personBeingEdited.attendance &&
                      (confirmDelete ? (
                        <Button
                          variant="destructive"
                          disabled={mutation.isPending}
                          onClick={() => save([editing], true)}
                        >
                          Confirm removal
                        </Button>
                      ) : (
                        <Button variant="outline" onClick={() => setConfirmDelete(true)}>
                          Remove attendance
                        </Button>
                      ))}
                  </div>
                </div>
              </SheetContent>
            </Sheet>
          )}
        </>
      )}
    </div>
  );
}
