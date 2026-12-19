import { monthRange } from "@/lib/site-office";
import { workPolicyOn } from "@/lib/employee-work-policy";
import { ImportBulkSelection, ImportIssues } from "./import-review-controls";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { ImportCounts, ImportFile, ImportStage, ImportTemplate } from "@/components/ui/import-file";
import { duplicateImportKeys, importSelection, updateImportSelection } from "@/lib/import-review";
import {
  EMPTY_HISTORY_FILTERS,
  filterHistoryRows,
  HISTORY_STATUS_LABELS,
  isSavedAttendanceDuplicate,
  REVIEWABLE_HOURS,
  type HistoryInclusion,
  type HistoryStatus,
} from "@/lib/payroll/history-selection";
import { MAX_WORKBOOK_BYTES } from "@/lib/payroll/workbook";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { withPayroll } from "@/integrations/supabase/payroll-database";
import { formatClock, rulesForDate, STATUS_TEXT } from "@/lib/attendance-rules";
import { usePayrollAccess, usePayrollScope } from "@/lib/payroll/api";
import {
  HISTORICAL_STATUSES,
  type HistoricalWorkbookRow,
  type HistoricalImportMode,
  type HistoricalWorkbookCheck,
} from "@/lib/payroll/historical-types";
import {
  HISTORY_FIELDS,
  detectHistoryLayout,
  downloadAttendanceTemplate,
  historyMapping,
  historyKey,
  historyDate,
  workbookPunch,
  readAttendanceDrafts,
  reviewAttendanceDrafts,
  type HistoryDraft,
  type HistoryMapping,
} from "@/lib/payroll/historical-workbook";
import type { EmployeeMatch, WorkbookCell } from "@/lib/payroll/import-preview";
import { runPayroll } from "@/lib/payroll/payroll.functions";
import { hoursAndMinutes, payrollMoney } from "@/lib/payroll/presentation";
import { useCalendar } from "./queries";
import { useSiteOffice } from "./context";
import { DailyPayroll, PayrollFigures } from "./payroll-presentation";
import { SavedShiftReview } from "./saved-shift-review";
import { PageTitle, inputClass } from "./ui";

type SavedHistory = EmployeeMatch & {
  days: number;
  reference: string | null;
  archived: string | null;
};
type Estimate = Extract<Awaited<ReturnType<typeof runPayroll>>, { estimate: unknown }>["estimate"];
const PAGE_SIZE = 15;
const BATCH = 2000;

async function historyRequest<T>(
  site: string,
  month: string,
  action: string,
  rows: HistoricalWorkbookRow[] = [],
  reviewed = false,
): Promise<T> {
  const { data, error } = await withPayroll(supabase).rpc("historical_attendance_request", {
    p_site: site,
    p_month: `${month}-01`,
    p_action: action,
    p_rows: rows,
    p_overtime_reviewed: reviewed,
  });
  if (error) {
    if (error.code === "PGRST202")
      throw new Error("Historical attendance is awaiting its database migration.");
    if (error.code === "42501")
      throw new Error("You do not have permission for this action at the selected site.");
    if (error.message.startsWith("Row ") || error.message.startsWith("Select "))
      throw new Error(error.message);
    throw new Error("The attendance request failed. Check the connection and try again.");
  }
  return data as T;
}

export function HistoricalAttendance() {
  const { site, sites, setSiteId, now } = useSiteOffice();
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageTitle
        title="Historical attendance import"
        description="Import completed attendance dates from Excel, including earlier days this month."
      />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <label className="grid gap-1 text-sm font-medium">
          Site
          <select
            className={inputClass}
            value={site?.id ?? ""}
            onChange={(event) => setSiteId(event.target.value)}
          >
            {sites
              .filter((item) => item.status !== "archived")
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
          </select>
        </label>
        <Button asChild variant="outline">
          <Link to="/site-office/salary">Back to payroll</Link>
        </Button>
      </div>
      {site && <HistoryPeriod key={site.id} site={site.id} today={now.date} />}
    </div>
  );
}

function HistoryPeriod({ site, today }: { site: string; today: string }) {
  const lastMonth = today.slice(0, 7);
  const access = usePayrollAccess();
  const [month, setMonth] = useState(lastMonth);
  const permitted = access.data?.capabilities.includes("import");
  return (
    <>
      <label className="grid max-w-xs gap-1 text-sm font-medium">
        Month and year
        <input
          className={inputClass}
          type="month"
          value={month}
          max={lastMonth}
          onChange={(event) => setMonth(event.target.value)}
        />
      </label>
      {access.isPending && <p role="status">Checking permissions…</p>}
      {permitted && (!month || month > lastMonth) && <ImportStage step="Setup" />}
      {!access.isPending && !permitted && <p>You need salary import permission for this site.</p>}
      {permitted && month && month <= lastMonth && (
        <HistoryReview
          key={month}
          site={site}
          month={month}
          canApprove={access.data?.capabilities.includes("approve") ?? false}
          canGenerate={access.data?.capabilities.includes("generate") ?? false}
          today={today}
        />
      )}
    </>
  );
}

function HistoryReview({
  site,
  month,
  canGenerate,
  canApprove,
  today,
}: {
  site: string;
  month: string;
  canGenerate: boolean;
  canApprove: boolean;
  today: string;
}) {
  const cache = useQueryClient();
  const scope = usePayrollScope();
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const [reading, setReading] = useState(false);
  const [outcome, setOutcome] = useState<{ saved: number; skipped: number; failed: number } | null>(
    null,
  );
  const [progress, setProgress] = useState("");
  const [search, setSearch] = useState("");
  const [book, setBook] = useState<Map<string, WorkbookCell[][]>>();
  const [sheet, setSheet] = useState("");
  const [header, setHeader] = useState(1);
  const [layout, setLayout] = useState<"daily" | "matrix">("daily");
  const [mapping, setMapping] = useState<HistoryMapping>({});
  const [cap, setCap] = useState("");
  const [drafts, setDrafts] = useState<HistoryDraft[]>([]);
  const [bulkDate, setBulkDate] = useState("");
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [backend, setBackend] = useState<Map<string, HistoricalWorkbookCheck>>(new Map());
  const [checked, setChecked] = useState(false);
  const [refreshRequested, setRefreshRequested] = useState(false);
  const [skip, setSkip] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [exceptionsConfirmed, setExceptionsConfirmed] = useState(false);
  const [importMode, setImportMode] = useState<HistoricalImportMode>("use_hours");
  const [bulkException, setBulkException] = useState("");
  const [employee, setEmployee] = useState("");
  const [estimate, setEstimate] = useState<Estimate>();
  const [estimateNote, setEstimateNote] = useState("");
  const [comparison, setComparison] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [filters, setFilters] = useState(EMPTY_HISTORY_FILTERS);
  const [editing, setEditing] = useState<HistoryDraft>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const roster = useQuery({
    queryKey: [...scope, "history-roster", month],
    queryFn: () => historyRequest<EmployeeMatch[]>(site, month, "roster"),
  });
  const saved = useQuery({
    queryKey: [...scope, "history-saved", month],
    queryFn: () => historyRequest<SavedHistory[]>(site, month, "saved"),
  });
  const calendar = useCalendar(site, `${month}-01`, monthRange(month).to);
  const rows = useMemo(
    () =>
      reviewAttendanceDrafts(
        drafts,
        roster.data ?? [],
        month,
        today,
        importMode,
        (date) => rulesForDate(calendar.data?.versions ?? [], date).policy,
        (worker, date) => workPolicyOn(calendar.data?.workPolicies, worker, date),
      ),
    [drafts, roster.data, month, today, importMode, calendar.data],
  );
  const workbookDuplicates = duplicateImportKeys(
    rows.flatMap(({ person, draft }) => {
      const date = historyDate(draft.date);
      return person && date ? [`${person.id}:${date}`] : [];
    }),
  );
  const counts = new Map<string, number>();
  const references = new Map<string, Set<string>>();
  for (const { draft, row } of rows) {
    if (!row || excluded.has(draft.key)) continue;
    const key = `${row.employeeId}:${row.date}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (row.reference !== null) {
      const refs = references.get(row.employeeId) ?? new Set<string>();
      refs.add(row.reference);
      references.set(row.employeeId, refs);
    }
  }
  const entries = rows.map((entry) => {
    const { row, person, draft, issues } = entry;
    const localProblem =
      (calendar.isError
        ? "Shift schedules could not be loaded. Reload the page."
        : !calendar.data
          ? "Loading shift schedules."
          : "") ||
      issues.join(" ") ||
      (row?.exceptionReason && (!canApprove || !exceptionsConfirmed)
        ? "A payroll reviewer must confirm this policy exception before it can be checked."
        : "") ||
      (!person
        ? draft.code
          ? "Employee ID did not match this site."
          : "Name did not match one employee. Enter their employee ID."
        : "") ||
      (row && (counts.get(`${row.employeeId}:${row.date}`) ?? 0) > 1
        ? "This employee and date appear more than once. Exclude or correct duplicates."
        : "") ||
      (row && (references.get(row.employeeId)?.size ?? 0) > 1
        ? "Use one monthly payable amount for the employee."
        : "") ||
      "";
    const date = historyDate(draft.date);
    const serverIssue = backend.get(draft.key)?.issue ?? "";
    const problem = localProblem || serverIssue;
    const duplicate =
      (!!person && !!date && workbookDuplicates.has(`${person.id}:${date}`)) ||
      isSavedAttendanceDuplicate(serverIssue);
    return {
      ...entry,
      key: draft.key,
      date,
      text: `${person?.name ?? ""} ${person?.code ?? ""} ${draft.name} ${draft.code} ${draft.date} ${date}`,
      staffType: person?.staffType?.trim() ?? "",
      shift: entry.shiftType ?? null,
      unmatched: !person,
      valid: !!row && !problem && (!duplicate || !excluded.has(draft.key)),
      needsReview:
        !!person &&
        !!problem &&
        !duplicate &&
        (entry.breakSuggestion !== null ||
          !!row?.exceptionReason ||
          REVIEWABLE_HOURS.test(serverIssue) ||
          entry.issues.some((issue) =>
            /choose day shift or night shift|shift.*review|review.*shift/i.test(issue),
          )),
      duplicate,
      problem,
      row: row
        ? {
            ...row,
            ...(row.exceptionReason && exceptionsConfirmed
              ? { exceptionConfirmed: true as const }
              : {}),
          }
        : null,
      localProblem,
    };
  });
  const ready = entries.flatMap(({ draft, row, problem }) =>
    row && !problem && !excluded.has(draft.key) ? [{ key: draft.key, row }] : [],
  );
  const checkable = entries.flatMap(({ draft, row, localProblem }) =>
    row && !localProblem && !excluded.has(draft.key) ? [{ key: draft.key, row }] : [],
  );
  const issues = entries.filter(({ draft, problem }) => problem && !excluded.has(draft.key)).length;
  const displayed = filterHistoryRows(entries, filters, search, excluded);
  const matching = new Set(displayed.map(({ key }) => key));
  const selection = importSelection(entries, matching, excluded);
  const dates = [...new Set(entries.map(({ date }) => date))].sort();
  const staffTypes = new Map(entries.map(({ staffType }) => [historyKey(staffType), staffType]));
  const maxPage = Math.max(0, Math.ceil(displayed.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, maxPage);
  const savedWorkers = new Map((saved.data ?? []).map((worker) => [worker.id, worker]));
  const choices = new Map<string, EmployeeMatch>(savedWorkers);
  for (const { person } of entries) if (person) choices.set(person.id, person);
  const picked = choices.has(employee) ? employee : choices.keys().next().value || "";
  const savedWorker = savedWorkers.get(picked);

  function changeFilters(next: Partial<typeof EMPTY_HISTORY_FILTERS>) {
    setFilters((previous) => ({ ...previous, ...next }));
    setPage(0);
  }

  function statusAction(status: HistoryStatus) {
    return { active: filters.status === status, onClick: () => changeFilters({ status }) };
  }

  function changeSelection(next: Set<string>) {
    if (next.size === excluded.size && [...next].every((key) => excluded.has(key))) return;
    setExcluded(next);
    // A fresh confirmation is required. Keep row-level results visible until rechecked.
    setChecked(false);
    setReviewed(false);
    setEstimate(undefined);
    setMessage("");
  }

  function invalidateReview(changed?: ReadonlySet<string>) {
    setBackend((previous) =>
      changed ? new Map([...previous].filter(([key]) => !changed.has(key))) : new Map(),
    );
    setChecked(false);
    setReviewed(false);
    setEstimate(undefined);
  }

  async function perform(action: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setMessage("");
    setProgress("");
    try {
      await action();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not complete this action.");
    } finally {
      setProgress("");
      setBusy(false);
      active.current = false;
    }
  }

  function mapSheet(name: string, grid: WorkbookCell[][]) {
    const found = detectHistoryLayout(grid, month);
    setSheet(name);
    setHeader(found.header);
    setLayout(found.layout);
    setMapping(historyMapping(grid[found.header - 1] ?? []));
    setDrafts([]);
    setEditing(undefined);
    invalidateReview();
  }

  function clearFile() {
    setFile(null);
    setFileError("");
    setBook(undefined);
    setDrafts([]);
    setOutcome(null);
    setMessage("");
    setEditing(undefined);
    setSearch("");
    invalidateReview();
  }

  async function choose(selected: File) {
    await perform(async () => {
      clearFile();
      setReading(true);
      setFile(selected);
      try {
        await load(selected);
      } catch (error) {
        setFileError(error instanceof Error ? error.message : "Could not open the workbook.");
      } finally {
        setReading(false);
      }
    });
  }

  async function load(file: File) {
    const { readPayrollWorkbook } = await import("@/lib/payroll/workbook");
    const next = readPayrollWorkbook(new Uint8Array(await file.arrayBuffer()), "attendance");
    const candidates = [...next]
      .map(([name, grid]) => ({
        name,
        grid,
        score: detectHistoryLayout(grid, month).score,
      }))
      .sort((a, b) => b.score - a.score);
    const best =
      candidates.find(({ name, score }) => /^worker attendance/i.test(name) && score > 1) ??
      candidates[0];
    if (!best) throw new Error("This workbook has no worksheets.");
    setBook(next);
    mapSheet(best.name, best.grid);
  }

  function prepare() {
    const next = readAttendanceDrafts(book?.get(sheet) ?? [], header, mapping, month, layout, cap);
    if (!next.length)
      throw new Error("There are no attendance rows in that worksheet for this selection.");
    setDrafts(next);
    setExceptionsConfirmed(false);
    setOutcome(null);
    setSearch("");
    setExcluded(new Set());
    setEditing(undefined);
    setPage(0);
    setFilters(EMPTY_HISTORY_FILTERS);
    invalidateReview();
  }

  async function check() {
    const results = new Map(backend);
    for (let index = 0; index < checkable.length; index += BATCH) {
      const batch = checkable.slice(index, index + BATCH);
      setProgress(`Checking records ${index + 1}–${index + batch.length} of ${checkable.length}…`);
      const checks = await historyRequest<HistoricalWorkbookCheck[]>(
        site,
        month,
        "check_excel",
        batch.map(({ row }) => row),
      );
      if (
        checks.length !== batch.length ||
        checks.some((check) => !check || typeof check !== "object")
      )
        throw new Error("Historical attendance is awaiting its database migration.");
      for (const [i, record] of batch.entries()) results.set(record.key, checks[i]!);
    }
    setBackend(results);
    setChecked(true);
    setReviewed(false);
    const failed = entries.filter(
      ({ draft, localProblem }) =>
        !excluded.has(draft.key) && (localProblem || results.get(draft.key)?.issue),
    ).length;
    setMessage(
      failed
        ? `${failed} rows need review before saving.`
        : "The selected rows passed the database checks.",
    );
  }

  const refreshValidation = useEffectEvent(() => {
    if (checkable.length) void perform(check);
  });
  useEffect(() => {
    if (!refreshRequested || busy) return;
    setRefreshRequested(false);
    refreshValidation();
    // Effect Events see the latest rows without becoming dependencies in React 19.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshRequested, busy]);

  async function save() {
    let savedCount = 0;
    const savedKeys = new Set<string>();
    try {
      for (let index = 0; index < ready.length; index += BATCH) {
        const batch = ready.slice(index, index + BATCH);
        setProgress(`Importing records ${index + 1}–${index + batch.length} of ${ready.length}…`);
        const result = await historyRequest<{ saved: number }>(
          site,
          month,
          "save",
          batch.map(({ row }) => row),
        );
        savedCount += result.saved;
        for (const { key } of batch) savedKeys.add(key);
      }
      setDrafts([]);
      setEstimate(undefined);
      setOutcome({ saved: savedCount, skipped: drafts.length - ready.length, failed: 0 });
    } catch (error) {
      setOutcome({
        saved: savedCount,
        skipped: drafts.length - ready.length,
        failed: ready.length - savedCount,
      });
      setDrafts((before) => before.filter(({ key }) => !savedKeys.has(key)));
      invalidateReview();
      const detail = error instanceof Error ? error.message : "Check the selection and try again.";
      throw new Error(
        savedCount
          ? `${savedCount} days were saved before this batch failed. Check the remaining rows again. ${detail}`
          : detail,
      );
    } finally {
      await Promise.all([
        cache.invalidateQueries({ queryKey: scope }),
        cache.invalidateQueries({ queryKey: ["site-office"] }),
      ]);
    }
  }

  async function calculate(write: boolean, testUpload = false) {
    setEstimate(undefined);
    const upload = testUpload
      ? ready.flatMap(({ key, row }) => {
          const hours = backend.get(key)?.hours;
          return row.employeeId === picked && hours ? [{ ...row, ...hours }] : [];
        })
      : [];
    const result = await runPayroll({
      data: {
        site,
        employeeId: picked,
        month: `${month}-01`,
        preview: !write,
        detailedPreview: !write,
        ...(upload.length ? { historicalPreview: upload } : {}),
      },
    });
    if (!result.ok) {
      if (/payroll is locked/i.test(result.message))
        throw new Error(
          "This month already has approved or archived payroll. Preview the calculation to review the amounts.",
        );
      throw new Error(result.message);
    }
    if (write) {
      await cache.invalidateQueries({ queryKey: scope });
      setMessage("Draft payroll generated. Open monthly payroll to review it.");
      return;
    }
    if ("estimate" in result && result.estimate) {
      setEstimate(result.estimate);
      setEstimateNote(
        upload.length
          ? "Test result using the checked upload rows. Overtime approvals already on record still apply."
          : "Preview using saved attendance and the current salary and payroll settings.",
      );
      setComparison(
        upload.find((row) => row.reference !== null)?.reference ??
          savedWorker?.reference ??
          savedWorker?.archived ??
          null,
      );
    }
  }

  const columns = book?.get(sheet)?.[header - 1] ?? [];
  const blockers = !ready.length
    ? "Include at least one valid, matched row."
    : !checked
      ? "Check the selected rows against saved records first."
      : issues && !skip
        ? "Correct or exclude the remaining issues, or choose to skip them."
        : !reviewed
          ? "Confirm that you reviewed the hours."
          : "";

  return (
    <div className="grid min-w-0 gap-4">
      {canApprove && <SavedShiftReview site={site} month={month} today={today} />}
      <ImportStage
        step={
          outcome && !outcome.failed
            ? "Import results"
            : reviewed && !blockers
              ? "Confirm import"
              : book
                ? "Review and validate"
                : "Upload"
        }
      />
      <section className="grid gap-3 rounded-lg border bg-card p-3">
        <h2 className="font-semibold">Attendance workbook</h2>
        <p className="text-sm text-muted-foreground">
          Choose completed dates before today in Bangladesh. Imported attendance is labelled
          separately from live attendance.
        </p>
        <ImportTemplate
          name="Historical attendance template"
          description="Employee IDs, dates, and either shift times, working hours, or both."
          onDownload={() => void perform(downloadAttendanceTemplate)}
          disabled={busy}
        />
        <ImportFile
          title="Historical attendance workbook"
          description="Use a daily sheet or a monthly attendance matrix."
          maxBytes={MAX_WORKBOOK_BYTES}
          file={file}
          state={
            reading
              ? "reading"
              : fileError
                ? "error"
                : checked || (outcome && !outcome.failed)
                  ? "reviewed"
                  : book
                    ? "open"
                    : undefined
          }
          records={
            drafts.length ||
            (outcome && !outcome.failed ? outcome.saved + outcome.skipped : undefined)
          }
          error={fileError}
          disabled={busy || !roster.data}
          onSelect={(next) => void choose(next)}
          onRemove={clearFile}
        />
        {roster.isPending && <p role="status">Loading employees…</p>}
        {roster.error && <p role="alert">{roster.error.message}</p>}
      </section>
      {book && (!outcome || !!outcome.failed) && (
        <details open={!drafts.length} className="min-w-0 rounded-lg border bg-card p-3">
          <summary className="cursor-pointer font-semibold">Match the worksheet columns</summary>
          <div className="mt-3 grid min-w-0 gap-3">
            <fieldset disabled={busy} className="grid min-w-0 gap-2 sm:grid-cols-2">
              <label className="grid min-w-0 gap-1 text-sm">
                Worksheet
                <select
                  aria-label="Worksheet"
                  className={inputClass}
                  value={sheet}
                  onChange={(event) =>
                    mapSheet(event.target.value, book.get(event.target.value) ?? [])
                  }
                >
                  {[...book.keys()].map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                Heading row
                <input
                  className={inputClass}
                  type="number"
                  min="1"
                  value={header}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    setHeader(next);
                    setMapping(historyMapping(book.get(sheet)?.[next - 1] ?? []));
                  }}
                />
              </label>
              <label className="grid gap-1 text-sm">
                Worksheet layout
                <select
                  className={inputClass}
                  value={layout}
                  onChange={(event) =>
                    setLayout(event.target.value === "matrix" ? "matrix" : "daily")
                  }
                >
                  <option value="daily">One row per employee and date</option>
                  <option value="matrix">Dates across columns (Sylhet layout)</option>
                </select>
              </label>
              {layout === "matrix" && (
                <label className="grid gap-1 text-sm">
                  Regular hours per day (optional)
                  <input
                    className={inputClass}
                    value={cap}
                    inputMode="decimal"
                    onChange={(event) => setCap(event.target.value)}
                  />
                </label>
              )}
              {(Object.keys(HISTORY_FIELDS) as (keyof HistoryMapping)[])
                .filter(
                  (key) =>
                    layout === "daily" ||
                    key === "code" ||
                    key === "name" ||
                    key === "remarks" ||
                    key === "reference",
                )
                .map((key) => (
                  <label key={key} className="grid min-w-0 gap-1 text-sm">
                    {HISTORY_FIELDS[key]}
                    <select
                      className={inputClass}
                      value={mapping[key] ?? ""}
                      onChange={(event) => {
                        const value = event.target.value;
                        setMapping(({ [key]: _previous, ...other }) =>
                          value ? { ...other, [key]: Number(value) } : other,
                        );
                      }}
                    >
                      <option value="">Not mapped</option>
                      {Array.from(columns, (cell, index) => (
                        <option key={index} value={index}>
                          Column {index + 1} ·{" "}
                          {(
                            historyDate(String(cell?.value ?? "")) || String(cell?.value ?? "")
                          ).slice(0, 55)}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
            </fieldset>
            {layout === "matrix" && (
              <p className="text-sm text-muted-foreground">
                Blank dates stay empty. Set a regular-hours limit to classify the excess as
                additional time, or enter the breakdown in each row. Overtime stays subject to
                review.
              </p>
            )}
            {!!drafts.length && (
              <p className="text-sm text-muted-foreground">
                Preparing the preview again replaces any edits made to these rows.
              </p>
            )}
            <Button
              className="w-fit"
              disabled={busy}
              onClick={() => void perform(async () => prepare())}
            >
              Prepare attendance preview
            </Button>
          </div>
        </details>
      )}
      {!!drafts.length && (
        <section className="grid gap-3 rounded-lg border bg-card p-3">
          <h2 className="font-semibold">Review attendance</h2>
          <ImportCounts
            items={[
              ["Total", entries.length, statusAction("all")],
              [
                checked ? "Valid" : "Ready to check",
                entries.filter(({ valid }) => valid).length,
                statusAction("valid"),
              ],
              [
                "Invalid",
                entries.filter(({ valid, needsReview }) => !valid && !needsReview).length,
                statusAction("invalid"),
              ],
              [
                "Needs review",
                entries.filter(({ needsReview }) => needsReview).length,
                statusAction("review"),
              ],
              [
                "Duplicates",
                entries.filter(({ duplicate }) => duplicate).length,
                statusAction("duplicates"),
              ],
              [
                "Unmatched",
                entries.filter(({ unmatched }) => unmatched).length,
                statusAction("unmatched"),
              ],
            ]}
          />
          <label className="grid max-w-sm gap-1 text-sm">
            Import mode
            <select
              className={inputClass}
              value={importMode}
              disabled={busy || !!editing}
              onChange={(e) => {
                setImportMode(e.target.value === "calculate" ? "calculate" : "use_hours");
                setExceptionsConfirmed(false);
                invalidateReview();
              }}
            >
              <option value="calculate">Calculate from shift times</option>
              <option value="use_hours">Use supplied working hours</option>
            </select>
          </label>
          <p className="text-sm text-muted-foreground">
            Attendance-based rows are checked against the shift policy. Fixed monthly salary uses 8
            payable hours for a full day and keeps the actual punches.
          </p>
          {importMode === "use_hours" &&
            (() => {
              const suggestions = entries.filter(
                ({ draft, person, breakSuggestion }) =>
                  person && !excluded.has(draft.key) && breakSuggestion !== null,
              );
              return (
                suggestions.length > 0 && (
                  <div className="grid gap-2 rounded-md border p-2 text-sm">
                    <p>
                      Suggested unpaid breaks use the punch span minus the supplied payable hours.
                    </p>
                    <ul className="max-h-32 overflow-auto">
                      {suggestions.map(({ draft, person, breakSuggestion }) => (
                        <li key={draft.key}>
                          {person?.name} · row {draft.line} · {breakSuggestion} minutes
                        </li>
                      ))}
                    </ul>
                    <Button
                      type="button"
                      variant="outline"
                      className="w-fit"
                      disabled={busy || !!editing}
                      onClick={() => {
                        const values = new Map(
                          suggestions.map(({ draft, breakSuggestion }) => [
                            draft.key,
                            String(breakSuggestion),
                          ]),
                        );
                        setDrafts((before) =>
                          before.map((row) =>
                            values.has(row.key) ? { ...row, breaks: values.get(row.key)! } : row,
                          ),
                        );
                        invalidateReview(new Set(values.keys()));
                        setRefreshRequested(true);
                      }}
                    >
                      Confirm {suggestions.length} suggested breaks
                    </Button>
                  </div>
                )
              );
            })()}
          {canApprove &&
            importMode === "use_hours" &&
            (() => {
              const eligible = entries.filter(
                ({ row, draft, person, problem }) =>
                  person &&
                  !excluded.has(draft.key) &&
                  !draft.exception &&
                  row &&
                  REVIEWABLE_HOURS.test(problem),
              );
              return (
                eligible.length > 0 && (
                  <div className="grid gap-2 rounded-md border p-2">
                    <label className="grid gap-1 text-sm">
                      Audit reason for {eligible.length} selected policy exceptions
                      <input
                        className={inputClass}
                        maxLength={500}
                        value={bulkException}
                        onChange={(e) => setBulkException(e.target.value)}
                      />
                    </label>
                    <Button
                      type="button"
                      variant="outline"
                      className="w-fit"
                      disabled={busy || !!editing || bulkException.trim().length < 5}
                      onClick={() => {
                        const keys = new Set(eligible.map(({ draft }) => draft.key));
                        setDrafts((rows) =>
                          rows.map((row) =>
                            keys.has(row.key) ? { ...row, exception: bulkException.trim() } : row,
                          ),
                        );
                        invalidateReview(keys);
                        setExceptionsConfirmed(true);
                        setRefreshRequested(true);
                      }}
                    >
                      Confirm {eligible.length} reviewed exceptions
                    </Button>
                  </div>
                )
              );
            })()}
          <ImportIssues
            issues={entries
              .filter(({ draft }) => !excluded.has(draft.key))
              .map(({ problem }) => problem)}
          />
          <div className="grid min-w-0 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            <label className="grid min-w-0 gap-1 text-sm">
              Search records
              <input
                type="search"
                className={inputClass}
                value={search}
                placeholder="Employee, ID or date"
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(0);
                }}
              />
            </label>
            <label className="grid min-w-0 gap-1 text-sm">
              Validation status
              <select
                className={inputClass}
                aria-label="Validation status"
                value={filters.status}
                onChange={(event) => changeFilters({ status: event.target.value as HistoryStatus })}
              >
                {Object.entries(HISTORY_STATUS_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid min-w-0 gap-1 text-sm">
              Selection
              <select
                className={inputClass}
                aria-label="Selection"
                value={filters.inclusion}
                onChange={(event) =>
                  changeFilters({ inclusion: event.target.value as HistoryInclusion })
                }
              >
                <option value="all">Included and excluded</option>
                <option value="included">Included only</option>
                <option value="excluded">Excluded only</option>
              </select>
            </label>
            <label className="grid min-w-0 gap-1 text-sm">
              Shift
              <select
                className={inputClass}
                aria-label="Shift"
                value={filters.shift}
                onChange={(event) => changeFilters({ shift: event.target.value })}
              >
                <option value="">All shifts</option>
                <option value="day">Day Shift</option>
                <option value="night">Night Shift</option>
                <option value="unassigned">Shift unassigned</option>
              </select>
            </label>
            <label className="grid min-w-0 gap-1 text-sm">
              Work date
              <select
                className={inputClass}
                aria-label="Work date"
                value={filters.date}
                onChange={(event) => changeFilters({ date: event.target.value })}
              >
                <option value="">All work dates</option>
                {dates.map((date) => (
                  <option key={date} value={date || "missing"}>
                    {date || "Missing or invalid date"}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid min-w-0 gap-1 text-sm">
              Staff Type
              <select
                className={inputClass}
                aria-label="Staff Type"
                value={filters.staffType}
                onChange={(event) => changeFilters({ staffType: event.target.value })}
              >
                <option value="">All staff types</option>
                {[...staffTypes]
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([key, label]) => (
                    <option key={key} value={key || "missing"}>
                      {label || "Staff Type unavailable"}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          <ImportBulkSelection
            counts={selection}
            disabled={busy || !!editing}
            onAction={(action) =>
              changeSelection(updateImportSelection(entries, matching, excluded, action))
            }
          />
          {drafts.some((row) => !row.date) && (
            <div className="flex flex-wrap items-end gap-2 rounded-md border p-2">
              <label className="grid gap-1 text-sm">
                Default date for blank rows
                <input
                  type="date"
                  className={inputClass}
                  value={bulkDate}
                  disabled={busy || !!editing}
                  onChange={(event) => setBulkDate(event.target.value)}
                />
              </label>
              <Button
                type="button"
                variant="outline"
                disabled={
                  busy ||
                  !!editing ||
                  bulkDate >= today ||
                  !historyDate(bulkDate).startsWith(`${month}-`)
                }
                onClick={() => {
                  setDrafts((before) =>
                    before.map((row) => (row.date ? row : { ...row, date: bulkDate })),
                  );
                  invalidateReview();
                }}
              >
                Fill blank dates
              </Button>
            </div>
          )}
          {editing && (
            <form
              className="grid gap-2 rounded-md border p-3 sm:grid-cols-2"
              onSubmit={(event) => {
                event.preventDefault();
                setDrafts((before) =>
                  before.map((row) => (row.key === editing.key ? editing : row)),
                );
                setEditing(undefined);
                setExceptionsConfirmed(false);
                invalidateReview();
              }}
            >
              <p className="font-medium sm:col-span-2">Edit worksheet row {editing.line}</p>
              {(Object.keys(HISTORY_FIELDS) as (keyof HistoryMapping)[]).map((key) => (
                <label className="grid gap-1 text-sm" key={key}>
                  {HISTORY_FIELDS[key]}
                  {key === "shift" ? (
                    <select
                      className={inputClass}
                      value={editing.shift}
                      onChange={(event) => setEditing({ ...editing, shift: event.target.value })}
                    >
                      <option value="">Detect from times or remarks</option>
                      {editing.shift && !["day", "night"].includes(editing.shift) && (
                        <option value={editing.shift}>{editing.shift}</option>
                      )}
                      <option value="day">Day Shift</option>
                      <option value="night">Night Shift</option>
                    </select>
                  ) : key === "status" ? (
                    <select
                      className={inputClass}
                      value={editing.status}
                      onChange={(event) => setEditing({ ...editing, status: event.target.value })}
                    >
                      <option value="">Use the recorded hours</option>
                      {!HISTORICAL_STATUSES.some((status) => status === editing.status) &&
                        editing.status && <option value={editing.status}>{editing.status}</option>}
                      {HISTORICAL_STATUSES.map((status) => (
                        <option key={status} value={status}>
                          {STATUS_TEXT[status]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      className={inputClass}
                      value={editing[key]}
                      onChange={(event) => setEditing({ ...editing, [key]: event.target.value })}
                    />
                  )}
                </label>
              ))}
              <div className="flex flex-wrap gap-2 sm:col-span-2">
                <Button type="submit">Save row edits</Button>
                <Button type="button" variant="outline" onClick={() => setEditing(undefined)}>
                  Cancel edit
                </Button>
              </div>
            </form>
          )}
          <ul className="divide-y rounded-md border">
            {displayed
              .slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)
              .map(
                ({
                  draft,
                  person,
                  problem,
                  duplicate,
                  overnight,
                  shiftType,
                  proposedNight,
                  fixedPay,
                }) => (
                  <li key={draft.key} className="grid gap-2 p-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                    <div className="min-w-0 break-words text-sm">
                      <p className="font-medium">
                        {person?.name || draft.name || draft.code || "Missing employee"} ·{" "}
                        {draft.date || "Missing date"}
                      </p>
                      <p className="text-muted-foreground">
                        Row {draft.line} ·{" "}
                        {shiftType === "night"
                          ? "Night Shift"
                          : shiftType === "day"
                            ? "Day Shift"
                            : "Shift unassigned"}
                        {proposedNight && " (suggested from remarks)"}
                        {person?.staffType && ` · ${person.staffType}`}
                        {draft.regular && ` · Regular ${draft.regular} h`}
                        {draft.additional && ` · Additional ${draft.additional} h`}
                        {draft.overtime && ` · Overtime ${draft.overtime} h`}
                        {draft.total && ` · Total ${draft.total} h`}
                        {draft.breaks && ` · Break ${draft.breaks}`}
                        {draft.unclassifiedHours &&
                          !draft.regular &&
                          !draft.additional &&
                          !draft.overtime &&
                          ` · ${draft.unclassifiedHours} recorded hours`}
                      </p>
                      {fixedPay && (
                        <p>
                          Actual{" "}
                          {fixedPay.actualMinutes === null
                            ? "not fully recorded"
                            : hoursAndMinutes(fixedPay.actualMinutes)}
                          {" · "}Regular payable {hoursAndMinutes(fixedPay.payableMinutes)}
                        </p>
                      )}
                      {(draft.mi || draft.mo || draft.ai || draft.fo) && (
                        <p className="text-muted-foreground">
                          Shift times ·{" "}
                          {[draft.mi, draft.mo, draft.ai, draft.fo]
                            .map((value) => {
                              const time = workbookPunch(value);
                              return Number.isNaN(time) ? value : formatClock(time);
                            })
                            .filter(Boolean)
                            .join(" / ")}
                          {overnight && " · Ends next day"}
                        </p>
                      )}
                      {person &&
                        draft.name &&
                        historyKey(person.name) !== historyKey(draft.name) && (
                          <p className="text-muted-foreground">
                            The workbook says {draft.name}. Verify the employee ID.
                          </p>
                        )}
                      {problem && <p className="text-destructive">{problem}</p>}
                      {duplicate && !problem && (
                        <p className="text-muted-foreground">
                          Another workbook row has this employee and work date.
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="flex min-h-10 items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={!excluded.has(draft.key)}
                          onChange={(event) => {
                            const next = new Set(excluded);
                            if (event.target.checked) next.delete(draft.key);
                            else next.add(draft.key);
                            changeSelection(next);
                          }}
                        />{" "}
                        Include row
                      </label>
                      <Button variant="outline" disabled={busy} onClick={() => setEditing(draft)}>
                        Edit row
                      </Button>
                    </div>
                  </li>
                ),
              )}
          </ul>
          {!displayed.length && <p>No rows match this filter.</p>}
          {maxPage > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <Button
                variant="outline"
                disabled={currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                Previous
              </Button>
              <span>
                Page {currentPage + 1} of {maxPage + 1}
              </span>
              <Button
                variant="outline"
                disabled={currentPage === maxPage}
                onClick={() => setPage(currentPage + 1)}
              >
                Next
              </Button>
            </div>
          )}
          <fieldset disabled={busy || !!editing} className="grid gap-2">
            <label className="flex min-h-9 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={skip}
                onChange={(event) => setSkip(event.target.checked)}
              />{" "}
              Skip invalid, duplicate and unmatched rows
            </label>
            <label className="flex min-h-9 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={reviewed}
                onChange={(event) => setReviewed(event.target.checked)}
              />{" "}
              I reviewed the historical hours and employee matches
            </label>
            {canApprove && drafts.some((row) => row.exception) && (
              <label className="flex min-h-10 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={exceptionsConfirmed}
                  onChange={(event) => {
                    setExceptionsConfirmed(event.target.checked);
                    invalidateReview(
                      new Set(drafts.filter((row) => row.exception).map((row) => row.key)),
                    );
                    if (event.target.checked) setRefreshRequested(true);
                  }}
                />
                Confirm the listed historical policy exceptions and their audit reasons
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={!checkable.length}
                onClick={() => void perform(check)}
              >
                Check selected rows
              </Button>
              <Button disabled={!!blockers} onClick={() => void perform(save)}>
                Import {ready.length} attendance records
              </Button>
            </div>
          </fieldset>
          {blockers && <p className="text-sm text-muted-foreground">{blockers}</p>}
        </section>
      )}
      {message && (
        <p role="status" className="break-words rounded-md border p-3 text-sm">
          {message}
        </p>
      )}
      {busy && (
        <p role="status" className="text-sm">
          {progress || (!reading ? "Working…" : "")}
        </p>
      )}
      {outcome && (
        <section className="grid gap-2 rounded-lg border bg-card p-3">
          <h2 className="font-semibold">Import results</h2>
          <ImportCounts
            items={[
              ["Imported", outcome.saved],
              ["Skipped", outcome.skipped],
              ["Failed or unsaved", outcome.failed],
            ]}
          />
          <p className="text-sm text-muted-foreground">
            Overtime is available for review. Importing does not approve overtime or finalize
            payroll.
          </p>
        </section>
      )}
      {(saved.error ||
        (canGenerate && (savedWorkers.size > 0 || (checked && ready.length > 0)))) && (
        <section className="grid gap-3 rounded-lg border bg-card p-3">
          <h2 className="font-semibold">Preview or generate payroll</h2>
          <p className="text-sm text-muted-foreground">
            Previews save nothing. Draft generation requires saved attendance and uses the existing
            salary structures, overtime rules, allowances and deductions.
          </p>
          {saved.error && <p role="alert">{saved.error.message}</p>}
          {!!choices.size && canGenerate && (
            <>
              <label className="grid max-w-md gap-1 text-sm">
                Employee for payroll
                <select
                  className={inputClass}
                  value={picked}
                  disabled={busy}
                  onChange={(event) => {
                    setEmployee(event.target.value);
                    setEstimate(undefined);
                  }}
                >
                  {[...choices.values()].map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name} · {person.code}
                    </option>
                  ))}
                </select>
              </label>
              {savedWorker && (
                <p className="text-sm">Historical attendance saved for {savedWorker.days} days.</p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={busy || !checked || !ready.some(({ row }) => row.employeeId === picked)}
                  onClick={() => void perform(() => calculate(false, true))}
                >
                  Test checked upload
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || !savedWorker}
                  onClick={() => void perform(() => calculate(false))}
                >
                  Preview saved hours
                </Button>
                <Button
                  disabled={busy || !savedWorker || savedWorker.archived !== null}
                  onClick={() => void perform(() => calculate(true))}
                >
                  Generate draft payroll
                </Button>
                {savedWorker && (
                  <Button variant="outline" asChild>
                    <Link
                      to="/site-office/salary"
                      search={{ employee: picked, month: `${month}-01` }}
                    >
                      Open monthly payroll
                    </Link>
                  </Button>
                )}
              </div>
              {savedWorker?.archived != null && (
                <p className="text-sm">
                  This month already has an archived salary. Preview the calculation to compare
                  amounts.
                </p>
              )}
            </>
          )}
          {estimate && (
            <>
              <p className="text-sm text-muted-foreground">{estimateNote}</p>
              <PayrollFigures
                items={[
                  ["Known actual hours", hoursAndMinutes(estimate.actualMinutes)],
                  ["Payable hours", hoursAndMinutes(estimate.payableMinutes)],
                  ["Payable overtime", hoursAndMinutes(estimate.overtimeMinutes)],
                  ["Regular pay", payrollMoney(estimate.regular)],
                  ["Overtime pay", payrollMoney(estimate.overtime)],
                  ["Allowances", payrollMoney(estimate.allowances)],
                  ["Deductions", payrollMoney(estimate.deductions)],
                  ["Final payable", payrollMoney(estimate.net)],
                  ...(comparison !== null
                    ? ([
                        ["Imported monthly payable", payrollMoney(comparison)],
                        [
                          "Calculated minus imported",
                          payrollMoney((BigInt(estimate.net) - BigInt(comparison)).toString()),
                        ],
                      ] as [string, string][])
                    : []),
                ]}
              />
              <DailyPayroll days={estimate.days ?? []} />
              {!!estimate.issues?.length && (
                <details className="text-sm">
                  <summary>Review {estimate.issues.length} payroll issues</summary>
                  <ul className="list-disc pl-5">
                    {estimate.issues.map((issue) => (
                      <li key={issue}>{issue}</li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
