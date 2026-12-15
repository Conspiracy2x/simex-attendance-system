import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";

import { ImportCounts, ImportFile, ImportStage, ImportTemplate } from "@/components/ui/import-file";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/site-office/ui";
import { ImportBulkSelection } from "@/components/site-office/import-review-controls";
import {
  duplicateImportKeys,
  importSelection,
  matchesImportFilter,
  updateImportSelection,
  type ImportFilter,
} from "@/lib/import-review";
import { formatClock } from "@/lib/attendance-rules";
import {
  OFFICE_STATUS,
  getOfficeRoster,
  officeSchedule,
  officeWorkbookDate,
  officeWorkbookHeaders,
  reviewOfficeWorkbook,
  writeOfficeAttendance,
  type OfficePerson,
  type OfficeSchedule,
} from "@/lib/head-office";
import { MAX_WORKBOOK_BYTES } from "@/lib/payroll/workbook";
import { downloadReportWorkbook } from "@/lib/report-workbook";
import { fetchCalendar, friendlyError, monthRange, refreshAttendance } from "@/lib/site-office";

const PAGE_SIZE = 15;
const MAX_ENTRIES = 1000;

export function OfficeAttendanceImport({
  site,
  date,
  today,
  roster,
  schedule,
  disabled,
}: {
  site: string;
  date: string;
  today: { date: string; minutes: number };
  roster: OfficePerson[];
  schedule: OfficeSchedule | null;
  disabled: boolean;
}) {
  const cache = useQueryClient();
  const lock = useRef(false);
  const [file, setFile] = useState<File | null>(null);
  const [grid, setGrid] = useState<unknown[][]>([]);
  const [phase, setPhase] = useState<"reading" | "saving" | null>(null);
  const [fileError, setFileError] = useState("");
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<{
    imported: number;
    skipped: number;
    failed: number;
  } | null>(null);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState<ImportFilter>("all");
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState("");
  const [validOnly, setValidOnly] = useState(false);
  const [edit, setEdit] = useState<{ line: number; values: string[] } | null>(null);
  const [monthly, setMonthly] = useState(false);
  const [contexts, setContexts] =
    useState<Map<string, { roster: OfficePerson[]; schedule: OfficeSchedule | null }>>();
  const [savedLines, setSavedLines] = useState<Set<number>>(new Set());
  const [failures, setFailures] = useState<Record<string, string>>({});
  const rows = useMemo(
    () =>
      grid.length
        ? reviewOfficeWorkbook(
            grid,
            date,
            roster,
            today,
            schedule?.breakMinutes ?? 0,
            contexts,
            excluded,
          )
        : [],
    [grid, date, roster, today, schedule, contexts, excluded],
  );
  const pending = rows.filter(({ line }) => !savedLines.has(line));
  const duplicates = duplicateImportKeys(
    pending.flatMap(({ person, day }) => (person && day ? [`${person.id}:${day}`] : [])),
  );
  const reviewRows = pending.map((row) => {
    const duplicate =
      row.duplicate || (!!row.person && duplicates.has(`${row.person.id}:${row.day}`));
    return {
      ...row,
      key: row.line,
      matched: !!row.person,
      duplicate,
      valid: !!row.entry && !failures[row.day] && (!duplicate || !excluded.has(row.line)),
      invalid: !!row.issue || !!failures[row.day],
      excluded: excluded.has(row.line),
    };
  });
  const selected = pending.filter(({ line }) => !excluded.has(line));
  const ready = selected.filter(({ entry }) => entry !== null);
  const invalid = selected.length - ready.length;
  const filtered = reviewRows.filter(
    (row) =>
      matchesImportFilter(filter, row) &&
      `${row.values[0]} ${row.person?.name ?? ""}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const matching = new Set(filtered.map(({ key }) => key));
  const statusAction = (status: ImportFilter) => ({
    active: filter === status,
    onClick: () => {
      setFilter(status);
      setPage(0);
    },
  });
  const lastPage = Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const busy = disabled || phase !== null;
  const blocker = edit
    ? "Save or cancel this row edit first."
    : !ready.length
      ? "Include at least one valid new record."
      : ready.length > MAX_ENTRIES
        ? "Use a workbook with up to 1,000 valid records per import."
        : invalid && !validOnly
          ? "Fix the flagged records or choose Import valid rows only."
          : !monthly && !schedule
            ? "Set an office schedule for the selected date."
            : "";

  function clearFile() {
    setFile(null);
    setGrid([]);
    setContexts(undefined);
    setSavedLines(new Set());
    setFailures({});
    setEdit(null);
    setFileError("");
    setMessage("");
    setResult(null);
    setValidOnly(false);
    setPage(0);
    setSearch("");
    setFilter("all");
    setExcluded(new Set());
  }

  async function getContexts(days: string[], previous = contexts) {
    const next = new Map(previous);
    const candidates = [...new Set(days)].filter(
      (day) => day.startsWith(date.slice(0, 7)) && day <= today.date && !next.has(day),
    );
    if (!candidates.length) return next;
    const { from, to } = monthRange(date.slice(0, 7));
    const calendar = await fetchCalendar(site, from, to);
    for (let index = 0; index < candidates.length; index += 5) {
      await Promise.all(
        candidates.slice(index, index + 5).map(async (day) => {
          next.set(day, {
            roster: await getOfficeRoster(site, day),
            schedule: officeSchedule(calendar.versions, day),
          });
        }),
      );
    }
    return next;
  }

  async function load(next: File) {
    if (lock.current) return;
    lock.current = true;
    clearFile();
    setFile(next);
    setPhase("reading");
    try {
      const { readPayrollWorkbook } = await import("@/lib/payroll/workbook");
      const sheets = readPayrollWorkbook(new Uint8Array(await next.arrayBuffer()));
      const sheet = sheets.values().next().value ?? [];
      const data = sheet.map((row) =>
        row.map((cell) => (cell?.error ? "Invalid cell" : cell?.value)),
      );
      const nextContexts = monthly
        ? await getContexts(
            data.slice(1).map((row) => officeWorkbookDate(row[1])),
            new Map(),
          )
        : undefined;
      if (
        !reviewOfficeWorkbook(data, date, roster, today, schedule?.breakMinutes ?? 0, nextContexts)
          .length
      )
        throw new Error("The workbook has no attendance records.");
      setContexts(nextContexts);
      setGrid(data);
    } catch (error) {
      setFileError(error instanceof Error ? error.message : "The workbook could not be read.");
    } finally {
      setPhase(null);
      lock.current = false;
    }
  }

  async function download() {
    try {
      await downloadReportWorkbook("head-office-attendance-template.xlsx", {
        headers: officeWorkbookHeaders,
        rows: [],
        sheet: "Office Attendance",
      });
    } catch {
      setMessage("Could not download the template. Try again.");
    }
  }

  async function save() {
    if (lock.current || blocker) return;
    lock.current = true;
    setPhase("saving");
    setMessage("");
    const grouped = new Map<string, typeof ready>();
    for (const row of ready) grouped.set(row.day, [...(grouped.get(row.day) ?? []), row]);
    const saved = new Set(savedLines);
    const errors: Record<string, string> = {};
    let imported = 0;
    try {
      for (const [day, group] of grouped) {
        try {
          await writeOfficeAttendance(
            site,
            day,
            group.map(({ entry }) => entry!),
          );
          group.forEach(({ line }) => saved.add(line));
          imported += group.length;
        } catch (error) {
          errors[day] = friendlyError(error);
        }
      }
      setSavedLines(saved);
      setFailures(errors);
      setResult({
        imported: saved.size,
        skipped: pending.length - ready.length,
        failed: ready.length - imported,
      });
      if (Object.keys(errors).length)
        setMessage("Review the failed dates below and retry the remaining records.");
      else setGrid([]);
      if (imported)
        await Promise.all([
          cache.invalidateQueries({ queryKey: ["head-office", site] }),
          cache.invalidateQueries({ queryKey: ["payroll"] }),
          cache.invalidateQueries({ queryKey: ["site-office", "employee-attendance", site] }),
          refreshAttendance(cache),
        ]);
    } finally {
      setPhase(null);
      lock.current = false;
    }
  }

  async function updateRow() {
    if (!edit || lock.current) return;
    lock.current = true;
    setPhase("reading");
    try {
      if (monthly) setContexts(await getContexts([officeWorkbookDate(edit.values[1])]));
      setGrid((before) =>
        before.map((row, index) => (index === edit.line - 1 ? edit.values : row)),
      );
      setEdit(null);
      setMessage("");
    } catch (error) {
      setMessage(friendlyError(error));
    } finally {
      setPhase(null);
      lock.current = false;
    }
  }

  return (
    <div className="mt-2 grid min-w-0 gap-3">
      <ImportStage
        step={
          result && !result.failed
            ? "Import results"
            : !rows.length
              ? "Upload"
              : blocker
                ? "Review and validate"
                : "Confirm import"
        }
      />
      <label className="grid gap-1 text-sm">
        Attendance period
        <select
          className={inputClass}
          value={monthly ? "month" : "day"}
          disabled={busy || !!file}
          onChange={(event) => setMonthly(event.target.value === "month")}
        >
          <option value="day">Single day · {date}</option>
          <option value="month">Multiple dates · {date.slice(0, 7)}</option>
        </select>
      </label>
      <ImportTemplate
        name="Head Office attendance template"
        description={
          monthly
            ? "Use one row per employee and date in the selected month."
            : `One row per employee for ${date}. Use AM/PM times.`
        }
        onDownload={() => void download()}
        disabled={busy}
      />
      <ImportFile
        title="Head Office Excel workbook"
        description="Include employee IDs, status and remarks for past dates."
        maxBytes={MAX_WORKBOOK_BYTES}
        file={file}
        state={
          phase === "reading"
            ? "reading"
            : fileError
              ? "error"
              : rows.length || result
                ? "reviewed"
                : undefined
        }
        records={
          rows.length || (result && !result.failed ? result.imported + result.skipped : undefined)
        }
        error={fileError}
        onSelect={(next) => void load(next)}
        onRemove={clearFile}
        disabled={busy}
      />
      {!!rows.length && (
        <section className="grid min-w-0 gap-3">
          <h3 className="text-sm font-semibold">Review attendance</h3>
          <ImportCounts
            items={[
              ["Total", pending.length, statusAction("all")],
              ["Valid", reviewRows.filter(({ valid }) => valid).length, statusAction("valid")],
              [
                "Invalid",
                reviewRows.filter(({ invalid }) => invalid).length,
                statusAction("errors"),
              ],
              [
                "Duplicates",
                reviewRows.filter(({ duplicate }) => duplicate).length,
                statusAction("duplicates"),
              ],
              [
                "Unmatched",
                reviewRows.filter(({ matched }) => !matched).length,
                statusAction("unmatched"),
              ],
              ["Excluded", pending.length - selected.length, statusAction("excluded")],
            ]}
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">
              Search employees
              <input
                className={inputClass}
                type="search"
                value={search}
                placeholder="Name or employee ID"
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(0);
                }}
              />
            </label>
            <label className="grid gap-1 text-sm">
              Show rows
              <select
                className={inputClass}
                value={filter}
                onChange={(event) => {
                  setFilter(event.target.value as ImportFilter);
                  setPage(0);
                }}
              >
                <option value="all">All rows</option>
                <option value="valid">Valid rows</option>
                <option value="errors">Rows with issues</option>
                <option value="duplicates">Duplicates</option>
                <option value="unmatched">Unmatched</option>
                <option value="included">Included</option>
                <option value="excluded">Excluded</option>
              </select>
            </label>
          </div>
          <ImportBulkSelection
            counts={importSelection(reviewRows, matching, excluded)}
            disabled={busy || !!edit}
            onAction={(action) =>
              setExcluded(updateImportSelection(reviewRows, matching, excluded, action))
            }
          />
          {edit && (
            <form
              className="grid min-w-0 gap-2 rounded-md border p-3 sm:grid-cols-2"
              onSubmit={(event) => {
                event.preventDefault();
                void updateRow();
              }}
            >
              <p className="text-sm font-medium sm:col-span-2">Edit spreadsheet row {edit.line}</p>
              {officeWorkbookHeaders.map((label, index) => (
                <label className="grid min-w-0 gap-1 text-sm" key={label}>
                  {label}
                  <input
                    className={inputClass}
                    value={edit.values[index]}
                    onChange={(event) =>
                      setEdit({
                        ...edit,
                        values: edit.values.map((value, field) =>
                          field === index ? event.target.value : value,
                        ),
                      })
                    }
                  />
                </label>
              ))}
              <div className="flex flex-wrap gap-2 sm:col-span-2">
                <Button type="submit">Save row edits</Button>
                <Button type="button" variant="outline" onClick={() => setEdit(null)}>
                  Cancel edit
                </Button>
              </div>
            </form>
          )}
          <ul className="divide-y rounded-md border">
            {filtered
              .slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)
              .map(({ line, person, values, issue, entry, day }) => (
                <li
                  key={line}
                  className="grid min-w-0 items-start gap-2 p-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto]"
                >
                  <div className="min-w-0 break-words">
                    <p className="font-medium">
                      {person?.name ?? (values[0] || "Missing employee ID")}
                    </p>
                    <p className="text-muted-foreground">
                      Row {line} · {day && `${day} · `}
                      {entry
                        ? `${OFFICE_STATUS[entry.status]} · ${formatClock(entry.checkIn)} · ${formatClock(entry.checkout)}`
                        : values[1]}
                    </p>
                    {(issue || failures[day]) && (
                      <p className="text-destructive">{issue || failures[day]}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex min-h-10 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={!excluded.has(line)}
                        disabled={busy || !!edit}
                        aria-label={`Include row ${line}`}
                        onChange={(event) => {
                          const include = event.target.checked;
                          setExcluded((before) => {
                            const next = new Set(before);
                            if (include) next.delete(line);
                            else next.add(line);
                            return next;
                          });
                        }}
                      />
                      Include row
                    </label>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="min-h-10 w-fit"
                      disabled={busy}
                      onClick={() => setEdit({ line, values })}
                    >
                      Edit row
                    </Button>
                  </div>
                </li>
              ))}
          </ul>
          {!filtered.length && <p className="text-sm text-muted-foreground">No rows match.</p>}
          {lastPage > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <Button
                variant="outline"
                disabled={!currentPage}
                onClick={() => setPage(currentPage - 1)}
              >
                Previous
              </Button>
              <span>
                Page {currentPage + 1} of {lastPage + 1}
              </span>
              <Button
                variant="outline"
                disabled={currentPage === lastPage}
                onClick={() => setPage(currentPage + 1)}
              >
                Next
              </Button>
            </div>
          )}
          {!!invalid && (
            <label className="flex min-h-10 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={validOnly}
                disabled={busy}
                onChange={(event) => setValidOnly(event.target.checked)}
              />
              Import valid rows only
            </label>
          )}
          {blocker && (
            <p className="text-sm text-muted-foreground" id="office-import-blocker">
              {blocker}
            </p>
          )}
          <Button
            className="w-fit"
            onClick={() => void save()}
            disabled={busy || !!blocker}
            aria-describedby={blocker ? "office-import-blocker" : undefined}
          >
            {phase === "saving" ? "Importing attendance…" : `Confirm import (${ready.length})`}
          </Button>
        </section>
      )}
      {message && (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      )}
      {result && (
        <ImportCounts
          items={[
            ["Imported", result.imported],
            ["Skipped", result.skipped],
            ["Failed", result.failed],
          ]}
        />
      )}
    </div>
  );
}
