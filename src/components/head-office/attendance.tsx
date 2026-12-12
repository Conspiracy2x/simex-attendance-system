import { downloadReportWorkbook } from "@/lib/report-workbook";
import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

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
  officeWorkbookEntries,
  officeWorkbookHeaders,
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
  const importPanel = useRef<HTMLDetailsElement>(null);
  const [chosenDate, setChosenDate] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<OfficeEntry | null>(null);
  const [bulk, setBulk] = useState<OfficeStatus | "standard" | null>(null);
  const [reason, setReason] = useState("");
  const [imported, setImported] = useState<OfficeEntry[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState("");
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
      setSelected([]);
      setBulk(null);
      setImported([]);
      setConfirmDelete(false);
      setReason("");
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["head-office", site.id] }),
        cache.invalidateQueries({ queryKey: ["payroll"] }),
        refreshAttendance(cache),
      ]);
    },
    onError: (error) => setNotice(friendlyError(error)),
  });
  function save(entries: OfficeEntry[], remove = false) {
    setNotice("");
    mutation.mutate({ entries, remove });
  }
  function reset(date: string) {
    setChosenDate(date);
    setSelected([]);
    setEditing(null);
    setBulk(null);
    setImported([]);
    setNotice("");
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
    return true;
  });
  const checked = new Set(selected);
  const unrecorded = people.filter((person) => !person.attendance).length;

  async function load(file: File) {
    setNotice("");
    setImported([]);
    try {
      const { readPayrollWorkbook } = await import("@/lib/payroll/workbook");
      const worksheets = readPayrollWorkbook(new Uint8Array(await file.arrayBuffer()));
      const sheet = worksheets.values().next().value ?? [];
      const rows = sheet.map((row) =>
        row.map((cell) => (cell?.error ? "Invalid cell" : cell?.value)),
      );
      const entries = officeWorkbookEntries(rows, date, people);
      if (!entries.length) throw new Error("The workbook has no attendance entries.");
      setImported(entries);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The workbook could not be read.");
    }
  }
  async function template() {
    await downloadReportWorkbook("head-office-attendance-template.xlsx", {
      headers: officeWorkbookHeaders,
      rows: [],
      sheet: "Office Attendance",
    });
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
          <Button onClick={() => open("attendance")}>Record or correct attendance</Button>
        ) : (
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
          <div className="flex flex-wrap gap-2">
            {schedule && (
              <Button
                variant="outline"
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
          <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_12rem]">
            <input
              className={`${inputClass} min-w-0 flex-1`}
              aria-label="Search employees"
              placeholder="Search name or employee ID"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <select
              aria-label="Filter attendance"
              className={inputClass}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            >
              <option value="">All employees</option>
              <option value="attention">Needs attention</option>
            </select>
          </div>
          {schedule && (
            <div className="workspace-card grid gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setSelected(checked.size ? [] : filtered.map((p) => p.id))}
                >
                  {checked.size ? "Clear selection" : "Select visible employees"}
                </Button>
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
                        save(
                          people
                            .filter((person) => checked.has(person.id))
                            .map((person) => ({
                              ...entryFor(person),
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
                      }}
                    >
                      Confirm changes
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
          <div className="grid gap-2">
            {filtered.map((person) => {
              const saved = person.attendance;
              return (
                <article
                  key={person.id}
                  className="workspace-card grid min-w-0 items-center gap-3 lg:grid-cols-[minmax(12rem,1.5fr)_1fr_1fr_auto]"
                >
                  <label className="flex min-h-10 items-center gap-2">
                    <input
                      type="checkbox"
                      disabled={!schedule || mutation.isPending}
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
                      <strong>{person.name}</strong> · {person.code}
                    </span>
                  </label>
                  <span className="text-sm">{saved ? officeStatus(saved) : "Not recorded"}</span>
                  <span className="text-sm text-muted-foreground">
                    {saved?.office.checkIn != null
                      ? `${formatClock(saved.office.checkIn)} · ${formatClock(saved.office.checkout)}`
                      : "—"}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!schedule || mutation.isPending}
                    onClick={() => {
                      setEditing(entryFor(person));
                      setConfirmDelete(false);
                    }}
                  >
                    {saved ? "Review or correct" : "Record"}
                  </Button>
                  {editing?.employeeId === person.id && schedule && (
                    <div className="grid min-w-0 gap-3 border-t pt-3 lg:col-span-full">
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
                      {saved && (
                        <p className="text-sm text-muted-foreground">
                          {formatDuration(saved.regular)} regular ·{" "}
                          {formatDuration(saved.additional)} additional ·{" "}
                          {formatDuration(saved.overtime)} overtime ·{" "}
                          {formatDuration(saved.office.earlyMinutes)} early
                          {saved.remarks ? ` · Previous remarks: ${saved.remarks}` : ""}
                        </p>
                      )}
                      <label className="grid gap-1 text-sm">
                        Remarks or reason for change
                        <textarea
                          className={inputClass}
                          value={editing.remarks}
                          maxLength={500}
                          onChange={(event) =>
                            setEditing({ ...editing, remarks: event.target.value })
                          }
                        />
                      </label>
                      <div className="flex flex-wrap gap-2">
                        <Button disabled={mutation.isPending} onClick={() => save([editing])}>
                          Save attendance
                        </Button>
                        <Button variant="ghost" onClick={() => setEditing(null)}>
                          Cancel
                        </Button>
                        {isAdmin &&
                          saved &&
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
                  )}
                </article>
              );
            })}
          </div>
          {schedule && (
            <details ref={importPanel} className="scroll-mt-24 rounded-lg border bg-card p-3">
              <summary className="cursor-pointer font-medium">Import attendance from Excel</summary>
              <div className="mt-3 grid gap-2">
                <p className="text-sm">
                  Use one worksheet for the selected date. Enter present, absent, half-day or leave.
                  Use AM/PM times and add remarks for past dates.
                </p>
                <Button
                  className="justify-self-start"
                  variant="outline"
                  onClick={() => void template()}
                >
                  Download template
                </Button>
                <input
                  aria-label="Head Office Excel workbook"
                  type="file"
                  accept=".xlsx"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void load(file);
                  }}
                />
                {imported.length > 0 && (
                  <>
                    <p className="text-sm">{imported.length} new entries ready for review.</p>
                    <ul className="max-h-56 overflow-auto text-sm">
                      {imported.map((row) => (
                        <li key={row.employeeId}>
                          {people.find((person) => person.id === row.employeeId)?.name} ·{" "}
                          {OFFICE_STATUS[row.status]} · {formatClock(row.checkIn)} ·{" "}
                          {formatClock(row.checkout)}
                        </li>
                      ))}
                    </ul>
                    <Button
                      className="justify-self-start"
                      disabled={mutation.isPending}
                      onClick={() => save(imported)}
                    >
                      Confirm Excel import
                    </Button>
                  </>
                )}
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}
