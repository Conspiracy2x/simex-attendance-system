import { importEmployeesWithPayment, useEmployeePaymentAccess } from "@/lib/employee-information";
import { PAYMENT_FIELDS } from "@/lib/employee-fields";
import { useQueryClient } from "@tanstack/react-query";
import { ImportFile, ImportStage, ImportTemplate } from "@/components/ui/import-file";
import { useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import {
  IMPORT_HEADERS,
  importTeamIndex,
  normalizeEmploymentType,
  parseCsv,
  readImportDrafts,
  toCsv,
  validateImport,
  type EmploymentType,
  type ImportDraft,
  type ImportEntry,
  type ImportValues,
} from "@/lib/employee-import";
import {
  downloadBlob,
  fetchTeams,
  friendlyError,
  soKeys,
  unwrap,
  type Employee,
  type Site,
  type Team,
} from "@/lib/site-office";
import {
  downloadSkippedImport,
  matchesImportFilter,
  duplicateImportKeys,
  importSelection,
  updateImportSelection,
  type ImportFilter,
  type SkippedImportRow,
} from "@/lib/import-review";
import { ImportBulkSelection, ImportIssues, ImportReviewControls } from "./import-review-controls";
import { Field, inputClass } from "./ui";

const TYPE_LABEL: Record<EmploymentType, string> = {
  permanent: "Permanent",
  contract: "Contractual",
  daily: "Daily Worker",
  temporary: "Temporary",
};
const PAGE_SIZE = 25;
const INSERT_BATCH = 200;
function rowStatus(row: ImportEntry) {
  return { matched: row.status === "existing", invalid: row.status === "invalid" };
}

function skippedRow(row: ImportEntry, reason: string): SkippedImportRow {
  return { row: row.line, code: row.values["Employee ID"], name: row.values.Name, reason };
}

async function readTable(file: File): Promise<string[][]> {
  if (/\.csv$/i.test(file.name)) return parseCsv(await file.text());
  const { readSheet } = await import("read-excel-file/browser");
  const sheet = await readSheet(file);
  const textOnly = new Set<string>(
    [PAYMENT_FIELDS.bank_number, PAYMENT_FIELDS.bkash_number, PAYMENT_FIELDS.routing].map((value) =>
      value.toLowerCase(),
    ),
  );
  return sheet.map((row, rowIndex) =>
    row.map((cell, column) => {
      if (
        rowIndex &&
        typeof cell === "number" &&
        textOnly.has(String(sheet[0]?.[column]).trim().toLowerCase())
      )
        return "Re-enter as text";
      const value =
        cell === null ? "" : cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell);
      if (
        rowIndex &&
        typeof cell === "number" &&
        /^(?:mobile|emergency contact number)$/i.test(String(sheet[0]?.[column]).trim()) &&
        /^1\d{9}$/.test(value)
      )
        return `0${value}`;
      return value;
    }),
  );
}

async function findEmployeeCodes(values: readonly string[]): Promise<string[]> {
  const codes = [
    ...new Set(values.map((code) => code.trim()).filter((code) => code && code.length <= 30)),
  ];
  const found: string[] = [];
  const querySize = 50;
  const parallelQueries = 4;
  for (let start = 0; start < codes.length; start += querySize * parallelQueries) {
    const batch = codes.slice(start, start + querySize * parallelQueries);
    const results = await Promise.all(
      Array.from({ length: Math.ceil(batch.length / querySize) }, (_, i) =>
        supabase
          .from("employees")
          .select("employee_code")
          .in("employee_code", batch.slice(i * querySize, (i + 1) * querySize)),
      ),
    );
    for (const result of results)
      found.push(...unwrap(result).map((row) => row.employee_code.toLowerCase()));
  }
  return found;
}

export function EmployeeImportDialog({
  site,
  teams,
  existing,
  onClose,
}: {
  site: Site;
  teams: Team[];
  existing: Employee[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const paymentAccess = useEmployeePaymentAccess(site.id);
  const allowPayment = paymentAccess.isSuccess && paymentAccess.data.allowed;
  const [drafts, setDrafts] = useState<ImportDraft[] | null>(null);
  const [knownTeams, setKnownTeams] = useState(teams);
  const [foundCodes, setFoundCodes] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const [search, setSearch] = useState("");
  const [phase, setPhase] = useState<"reading" | "checking" | "saving" | null>(null);
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState("");
  const [confirmedTeams, setConfirmedTeams] = useState(false);
  const [done, setDone] = useState<{
    added: number;
    skipped: SkippedImportRow[];
    teamsCreated: number;
    failed: string[];
  } | null>(null);
  const [filter, setFilter] = useState<ImportFilter>("all");
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(new Set());
  const [validOnly, setValidOnly] = useState(true);
  const [page, setPage] = useState(0);
  const [editLine, setEditLine] = useState<number | null>(null);
  const inProgress = useRef(false);
  const existingCodes = useMemo(
    () =>
      new Set([...existing.map((employee) => employee.employee_code.toLowerCase()), ...foundCodes]),
    [existing, foundCodes],
  );
  const result = useMemo(() => {
    if (!drafts) return null;
    const entries = validateImport(drafts, existingCodes, knownTeams, allowPayment);
    if (!excluded.size) return entries;
    const selected = validateImport(
      drafts.filter((row) => !excluded.has(row.line)),
      existingCodes,
      knownTeams,
      allowPayment,
    );
    const byLine = new Map(selected.entries.map((row) => [row.line, row]));
    return {
      ...selected,
      entries: entries.entries.map((row) => byLine.get(row.line) ?? row),
    };
  }, [drafts, excluded, existingCodes, knownTeams, allowPayment]);
  const previewRows = result?.entries ?? [];
  const duplicateCodes = duplicateImportKeys(
    previewRows.flatMap(({ values }) => {
      const code = values["Employee ID"].trim().toLowerCase();
      return code ? [code] : [];
    }),
  );
  const selectionRows = previewRows.map((row) => {
    const duplicate =
      row.status === "existing" ||
      duplicateCodes.has(row.values["Employee ID"].trim().toLowerCase());
    return {
      ...rowStatus(row),
      key: row.line,
      duplicate,
      valid: row.status === "new" && (!duplicate || !excluded.has(row.line)),
      excluded: row.status === "existing" || excluded.has(row.line),
    };
  });
  const effectiveExclusions = new Set(
    selectionRows.filter((row) => row.excluded).map(({ key }) => key),
  );
  const previewByLine = new Map(selectionRows.map((row) => [row.key, row]));
  const skipped = useMemo(
    () =>
      result?.entries.flatMap((row) => {
        if (excluded.has(row.line)) return [skippedRow(row, "Excluded in the preview.")];
        if (row.status === "existing") return [skippedRow(row, "Employee code already exists.")];
        if (row.status === "invalid") return [skippedRow(row, row.problems.join(" "))];
        return [];
      }) ?? [],
    [excluded, result],
  );
  const matching = previewRows.filter(
    ({ line, values }) =>
      matchesImportFilter(filter, previewByLine.get(line)!) &&
      `${values.Name} ${values["Employee ID"]}`.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const matchingKeys = new Set(
    matching.filter(({ status }) => status !== "existing").map(({ line }) => line),
  );
  const pageCount = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const editing = result?.entries.find((row) => row.line === editLine);

  const choose = async (file: File) => {
    if (inProgress.current) return;
    inProgress.current = true;
    setPhase("reading");
    setFile(file);
    setFileError("");
    setSearch("");
    setMessage("");
    setDrafts(null);
    setFoundCodes([]);
    setDone(null);
    setEditLine(null);
    setExcluded(new Set());
    setValidOnly(true);
    setPage(0);
    setFilter("all");
    setConfirmedTeams(false);
    try {
      const next = readImportDrafts(await readTable(file));
      if (!next.length) throw new Error("This spreadsheet has no employee rows.");
      const [codes, currentTeams] = await Promise.all([
        findEmployeeCodes(next.map((row) => row.values["Employee ID"])),
        fetchTeams(site.id),
      ]);
      setKnownTeams(currentTeams);
      setFoundCodes(codes);
      setDrafts(next);
    } catch (error) {
      setFileError(`Could not prepare the import. ${friendlyError(error)}`);
    } finally {
      inProgress.current = false;
      setPhase(null);
    }
  };

  const saveEdit = async (entry: ImportEntry, values: ImportValues) => {
    if (inProgress.current) return;
    inProgress.current = true;
    setPhase("checking");
    setMessage("");
    try {
      if (entry.values["Employee ID"] !== values["Employee ID"]) {
        const codes = await findEmployeeCodes([values["Employee ID"]]);
        setFoundCodes((before) => [...before, ...codes]);
      }
      setDrafts(
        (items) =>
          items?.map((row) => (row.line === entry.line ? { ...row, values } : row)) ?? null,
      );
      setConfirmedTeams(false);
      setEditLine(null);
    } catch (error) {
      setMessage(`Could not check the employee ID. ${friendlyError(error)}`);
    } finally {
      inProgress.current = false;
      setPhase(null);
    }
  };

  const blockers = [
    !result ? "Upload a workbook to begin." : null,
    result && !result.newEmployees.length ? "Include at least one valid new employee." : null,
    !validOnly && result?.invalidCount
      ? "Correct or exclude the invalid rows, or turn on Import valid rows only."
      : null,
    result?.missingTeams.size && !confirmedTeams ? "Confirm creation of the missing teams." : null,
    editing ? "Save or close the row you are editing." : null,
  ].filter(Boolean);
  const confirm = async () => {
    if (!result || !drafts || blockers.length || inProgress.current) return;
    inProgress.current = true;
    setPhase("saving");
    setMessage("");
    setProgress("Checking team names…");
    let teamsCreated = 0;
    const failed: string[] = [];
    let added = 0;
    const skippedAtSave = [...skipped];
    try {
      const freshTeams = await fetchTeams(site.id);
      setKnownTeams(freshTeams);
      const fresh = validateImport(
        drafts.filter((row) => !excluded.has(row.line)),
        existingCodes,
        freshTeams,
        allowPayment,
      );
      if ([...fresh.missingTeams.keys()].some((key) => !result.missingTeams.has(key))) {
        setConfirmedTeams(false);
        setMessage("The site’s teams changed. Review the missing teams and confirm again.");
        return;
      }

      const names = [...fresh.missingTeams.values()];
      for (let start = 0; start < names.length; start += INSERT_BATCH) {
        const batch = names.slice(start, start + INSERT_BATCH);
        setProgress(`Creating missing teams (${start} of ${names.length})…`);
        const created = unwrap(
          await supabase
            .from("teams")
            .upsert(
              batch.map((name) => ({ site_id: site.id, name })),
              {
                onConflict: "site_id,name",
                ignoreDuplicates: true,
              },
            )
            .select("id"),
        );
        teamsCreated += created.length;
      }

      const finalTeams = names.length ? await fetchTeams(site.id) : freshTeams;
      setKnownTeams(finalTeams);
      const byName = importTeamIndex(finalTeams);
      const records = fresh.newEmployees.flatMap(({ employee, missingTeamKey, payment }) => {
        if (!employee) return [];
        const team = missingTeamKey ? byName.get(missingTeamKey) : undefined;
        if (missingTeamKey && !team)
          throw new Error(
            "A team could not be matched after creation. Review the site’s teams and try again.",
          );
        return [
          {
            record: { ...employee, team_id: team?.id ?? employee.team_id, site_id: site.id },
            payment,
          },
        ];
      });

      const rowsByCode = new Map(
        fresh.newEmployees.map((row) => [row.employee?.employee_code, row]),
      );
      for (let start = 0; start < records.length; start += INSERT_BATCH) {
        const batch = records.slice(start, start + INSERT_BATCH);
        setProgress(`Saving employees (${start} of ${records.length})…`);
        try {
          const saved = batch.some((entry) => entry.payment)
            ? await importEmployeesWithPayment(
                site.id,
                batch.map(({ record, payment }) => ({
                  ...record,
                  ...(payment ? { payment } : {}),
                })),
              )
            : unwrap(
                await supabase
                  .from("employees")
                  .upsert(
                    batch.map(({ record }) => record),
                    { onConflict: "employee_code", ignoreDuplicates: true },
                  )
                  .select("employee_code"),
              );
          added += saved.length;
          const savedCodes = new Set(saved.map((record) => record.employee_code));
          for (const { record } of batch) {
            const row = rowsByCode.get(record.employee_code);
            if (row && !savedCodes.has(record.employee_code))
              skippedAtSave.push(skippedRow(row, "Employee code was already saved."));
          }
        } catch (error) {
          for (const { record } of batch) {
            const row = rowsByCode.get(record.employee_code);
            if (row)
              skippedAtSave.push(
                skippedRow(row, "Could not save this batch. See the import results."),
              );
          }
          failed.push(
            `Employee IDs ${batch[0]?.record.employee_code}–${batch.at(-1)?.record.employee_code}: ${friendlyError(error)}`,
          );
        }
      }
      setDone({
        added,
        skipped: skippedAtSave,
        teamsCreated,
        failed,
      });
    } catch (error) {
      setConfirmedTeams(false);
      setMessage(
        `Could not finish the import. ${friendlyError(error)}${teamsCreated ? ` ${teamsCreated} teams were already created.` : ""}`,
      );
    } finally {
      inProgress.current = false;
      setPhase(null);
      setProgress("");
      void queryClient.invalidateQueries({ queryKey: soKeys.employees(site.id) });
      void queryClient.invalidateQueries({ queryKey: soKeys.teams(site.id) });
    }
  };

  const busy = phase !== null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !inProgress.current) onClose();
      }}
    >
      <DialogContent className="max-h-[92dvh] min-w-0 overflow-x-hidden overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Import employees to {site.name}</DialogTitle>
          <DialogDescription>
            Upload an Excel or CSV file, review the records, and correct any invalid rows before
            saving.
          </DialogDescription>
        </DialogHeader>
        <ImportStage
          step={
            done
              ? "Import results"
              : !drafts
                ? "Upload"
                : blockers.length
                  ? "Review and validate"
                  : "Confirm import"
          }
        />
        <details open={!file} className="min-w-0">
          <summary className="min-h-9 cursor-pointer py-2 text-sm font-medium">
            Download templates
          </summary>
          <div className="grid min-w-0 gap-2">
            <ImportTemplate
              name="Employee Excel template"
              description={
                allowPayment
                  ? "Employee profiles with optional bank and bKash columns."
                  : "Employee profiles, employment type and team."
              }
              href={`${import.meta.env.BASE_URL}simex-employees-template.xlsx`}
              disabled={busy}
            />
            <ImportTemplate
              name="Employee CSV template"
              description="Use a plain spreadsheet with the same column headings."
              disabled={busy}
              onDownload={() =>
                downloadBlob(
                  new Blob([toCsv([IMPORT_HEADERS])], { type: "text/csv" }),
                  "simex-employees-template.csv",
                )
              }
            />
          </div>
        </details>
        {drafts?.some((row) => row.legacyDepartment && !row.values["Staff Type"]) && (
          <div className="my-2 flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
            <p>
              Legacy Department values are separate. Review them before using them as Staff Type.
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={busy || !!editing}
              onClick={() => {
                setDrafts(
                  (rows) =>
                    rows?.map((row) =>
                      row.legacyDepartment && !row.values["Staff Type"]
                        ? {
                            ...row,
                            values: { ...row.values, "Staff Type": row.legacyDepartment },
                          }
                        : row,
                    ) ?? null,
                );
                setConfirmedTeams(false);
              }}
            >
              Map legacy Department to blank Staff Type
            </Button>
          </div>
        )}
        <ImportFile
          title="Employee spreadsheet"
          description="Select an Excel or CSV file for this work location."
          extensions={[".xlsx", ".csv"]}
          file={file}
          state={
            phase === "reading" ? "reading" : fileError ? "error" : drafts ? "reviewed" : undefined
          }
          records={drafts?.length}
          error={fileError}
          disabled={busy}
          onSelect={(next) => void choose(next)}
          onRemove={() => {
            setFile(null);
            setFileError("");
            setDrafts(null);
            setDone(null);
            setMessage("");
            setEditLine(null);
            setSearch("");
          }}
        />
        {message ? (
          <p role="alert" className="text-sm text-destructive">
            {message}
          </p>
        ) : null}
        {busy && phase !== "reading" ? (
          <p role="status" className="text-sm">
            {progress || "Checking employee ID…"}
          </p>
        ) : null}
        {done ? (
          <div role="status" className="grid gap-1 rounded-md border bg-muted p-3 text-sm">
            <p className="font-medium">
              {done.added} employees added. {done.teamsCreated} teams created.
            </p>
            <p>{done.skipped.length} rows skipped.</p>
            {done.skipped.length > 0 && (
              <Button
                type="button"
                variant="outline"
                className="w-fit"
                onClick={() => downloadSkippedImport(done.skipped, "employees")}
              >
                Download skipped rows
              </Button>
            )}
            {done.failed.map((failure) => (
              <p key={failure} className="text-destructive">
                {failure}
              </p>
            ))}
            {done.failed.length ? (
              <p>
                After checking the failed batches, upload the file again to retry. Already imported
                IDs will be skipped.
              </p>
            ) : null}
          </div>
        ) : result ? (
          <div className="grid min-w-0 gap-3 text-sm">
            <ImportIssues
              issues={result.entries
                .filter((row) => !excluded.has(row.line))
                .flatMap((row) => row.problems)}
            />
            <ImportReviewControls
              counts={{
                total: result.entries.length,
                duplicates: selectionRows.filter(({ duplicate }) => duplicate).length,
                skipped: skipped.length,
                matched: result.entries.filter((row) => row.status === "existing").length,
                unmatched: result.entries.filter((row) => row.status !== "existing").length,
                invalid: result.entries.filter((row) => row.status === "invalid").length,
                ready: selectionRows.filter(({ valid }) => valid).length,
              }}
              filter={filter}
              onFilter={(value) => {
                setFilter(value);
                setPage(0);
              }}
              validOnly={validOnly}
              onValidOnly={setValidOnly}
              onExclude={(kind) => {
                setExcluded(
                  (before) =>
                    new Set([
                      ...before,
                      ...result.entries
                        .filter((row) => matchesImportFilter(kind, rowStatus(row)))
                        .map((row) => row.line),
                    ]),
                );
                setConfirmedTeams(false);
              }}
              onInclude={() => {
                setExcluded(new Set());
                setConfirmedTeams(false);
              }}
              disabled={busy || !!editing}
            />
            <label className="grid max-w-xs gap-1 text-sm">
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
            <ImportBulkSelection
              counts={importSelection(selectionRows, matchingKeys, effectiveExclusions)}
              disabled={busy || !!editing}
              onAction={(action) => {
                setExcluded(
                  updateImportSelection(selectionRows, matchingKeys, effectiveExclusions, action),
                );
                setConfirmedTeams(false);
              }}
            />
            <p className="text-muted-foreground">
              Matched rows are already in the employee directory and are skipped. Review unmatched
              rows to create new profiles. Edit a row to assign a missing employee code.
            </p>
            {skipped.length > 0 && (
              <Button
                type="button"
                variant="outline"
                className="w-fit"
                onClick={() => downloadSkippedImport(skipped, "employees")}
              >
                Download skipped rows
              </Button>
            )}
            {result.missingTeams.size > 0 ? (
              <div className="grid gap-2 rounded-md border p-3">
                <p className="font-medium">Teams to create at this site</p>
                <ul className="list-inside list-disc break-words text-muted-foreground">
                  {[...result.missingTeams].map(([key, name]) => (
                    <li key={key}>{name}</li>
                  ))}
                </ul>
                <label className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={confirmedTeams}
                    disabled={busy}
                    onChange={(event) => setConfirmedTeams(event.target.checked)}
                  />
                  Create these teams and assign the corresponding employees.
                </label>
              </div>
            ) : null}
            {editing ? (
              <EditImportRow
                key={editing.line}
                entry={editing}
                allowPayment={allowPayment}
                busy={busy}
                onCancel={() => setEditLine(null)}
                onSave={(values) => void saveEdit(editing, values)}
              />
            ) : (
              <>
                {matching.length ? (
                  <ul className="divide-y rounded-md border">
                    {matching
                      .slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)
                      .map((row) => (
                        <li
                          key={row.line}
                          className="grid min-w-0 gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_auto]"
                        >
                          <div className="min-w-0 break-words">
                            <p className="font-medium">{row.values.Name || "Missing name"}</p>
                            <p className="text-muted-foreground">
                              Line {row.line} · {row.values["Employee ID"] || "Missing ID"}
                              {row.employee
                                ? ` · ${TYPE_LABEL[row.employee.employment_type]} · ${row.teamName || "Unassigned"}${row.missingTeamKey ? " (new team)" : ""}`
                                : ""}
                            </p>
                            {excluded.has(row.line) && (
                              <p className="text-muted-foreground">Excluded from import.</p>
                            )}
                            {row.status === "existing" ? (
                              <p>Already exists. This record will be skipped.</p>
                            ) : null}
                            {row.payment && (
                              <p className="text-muted-foreground">
                                Payment details included (masked in preview).
                              </p>
                            )}
                            {row.problems.length > 0 ? (
                              <p className="text-destructive">{row.problems.join(" ")}</p>
                            ) : null}
                          </div>
                          {row.status !== "existing" && (
                            <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                              <label className="flex min-h-10 items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={!excluded.has(row.line)}
                                  disabled={busy}
                                  aria-label={`Include line ${row.line}`}
                                  onChange={(event) => {
                                    const include = event.target.checked;
                                    setExcluded((before) => {
                                      const next = new Set(before);
                                      if (include) next.delete(row.line);
                                      else next.add(row.line);
                                      return next;
                                    });
                                    setConfirmedTeams(false);
                                  }}
                                />
                                Include
                              </label>
                              <Button
                                type="button"
                                variant="outline"
                                className="h-11"
                                aria-label={`Edit line ${row.line}`}
                                disabled={busy}
                                onClick={() => setEditLine(row.line)}
                              >
                                Edit
                              </Button>
                            </div>
                          )}
                        </li>
                      ))}
                  </ul>
                ) : (
                  <p className="rounded-md border p-3 text-muted-foreground">
                    No matching records.
                  </p>
                )}
                {pageCount > 1 ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11"
                      disabled={currentPage === 0}
                      onClick={() => setPage(currentPage - 1)}
                    >
                      Previous
                    </Button>
                    <span>
                      Page {currentPage + 1} of {pageCount}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11"
                      disabled={currentPage + 1 === pageCount}
                      onClick={() => setPage(currentPage + 1)}
                    >
                      Next
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : null}
        {!done && drafts && blockers.length > 0 && (
          <p
            id="employee-import-blockers"
            className="text-sm text-muted-foreground"
            aria-live="polite"
          >
            {blockers.join(" ")}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            onClick={onClose}
            disabled={busy}
          >
            {done ? "Close" : "Cancel"}
          </Button>
          {!done && drafts ? (
            <Button
              type="button"
              className="h-11"
              aria-describedby={blockers.length ? "employee-import-blockers" : undefined}
              disabled={busy || blockers.length > 0}
              onClick={() => void confirm()}
            >
              {phase === "saving"
                ? "Importing…"
                : `Confirm import (${result?.newEmployees.length ?? 0})`}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditImportRow({
  entry,
  allowPayment,
  busy,
  onCancel,
  onSave,
}: {
  entry: ImportEntry;
  allowPayment: boolean;
  busy: boolean;
  onCancel: () => void;
  onSave: (values: ImportValues) => void;
}) {
  const [values, setValues] = useState(entry.values);
  const employment = normalizeEmploymentType(values["Employment Type"]);
  return (
    <form
      className="grid gap-3 rounded-md border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(values);
      }}
    >
      <p className="font-medium">Edit line {entry.line}</p>
      {entry.problems.length > 0 ? (
        <p className="text-destructive">{entry.problems.join(" ")}</p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {IMPORT_HEADERS.map((name, index) => {
          if (!allowPayment && Object.values(PAYMENT_FIELDS).some((column) => column === name))
            return null;
          const id = `import-field-${index}`;
          return (
            <Field
              key={name}
              label={name}
              htmlFor={id}
              {...(name === "Team" ? { hint: "Leave blank for Unassigned." } : {})}
            >
              {name === "Employment Type" ? (
                <select
                  id={id}
                  className={inputClass}
                  value={employment ?? ""}
                  onChange={(event) => setValues({ ...values, [name]: event.target.value })}
                >
                  {!employment ? (
                    <option value="" disabled>
                      Invalid: {values[name]}
                    </option>
                  ) : null}
                  {Object.entries(TYPE_LABEL).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  id={id}
                  value={values[name]}
                  onChange={(event) => setValues({ ...values, [name]: event.target.value })}
                />
              )}
            </Field>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy} className="h-11">
          Save row
        </Button>
        <Button type="button" variant="outline" disabled={busy} className="h-11" onClick={onCancel}>
          Cancel edit
        </Button>
      </div>
    </form>
  );
}
