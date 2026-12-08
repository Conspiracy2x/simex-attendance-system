import { useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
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
import { Field, inputClass } from "./ui";

const TYPE_LABEL: Record<EmploymentType, string> = {
  permanent: "Permanent",
  contract: "Contractual",
  daily: "Daily Worker",
  temporary: "Temporary",
};
const PAGE_SIZE = 25;
const INSERT_BATCH = 200;
type Filter = "all" | ImportEntry["status"];

async function readTable(file: File): Promise<string[][]> {
  if (/\.csv$/i.test(file.name)) return parseCsv(await file.text());
  const { readSheet } = await import("read-excel-file/browser");
  const sheet = await readSheet(file);
  return sheet.map((row) =>
    row.map((cell) =>
      cell === null ? "" : cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell),
    ),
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
  const [drafts, setDrafts] = useState<ImportDraft[] | null>(null);
  const [knownTeams, setKnownTeams] = useState(teams);
  const [foundCodes, setFoundCodes] = useState<string[]>([]);
  const [fileName, setFileName] = useState("");
  const [phase, setPhase] = useState<"reading" | "checking" | "saving" | null>(null);
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState("");
  const [confirmedTeams, setConfirmedTeams] = useState(false);
  const [done, setDone] = useState<{
    added: number;
    skipped: number;
    invalid: number;
    teamsCreated: number;
    failed: string[];
  } | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(0);
  const [editLine, setEditLine] = useState<number | null>(null);
  const inProgress = useRef(false);
  const existingCodes = useMemo(
    () =>
      new Set([...existing.map((employee) => employee.employee_code.toLowerCase()), ...foundCodes]),
    [existing, foundCodes],
  );
  const result = useMemo(
    () => drafts && validateImport(drafts, existingCodes, knownTeams),
    [drafts, existingCodes, knownTeams],
  );
  const filtered = useMemo(
    () => result?.entries.filter((row) => filter === "all" || row.status === filter) ?? [],
    [filter, result],
  );
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const editing = result?.entries.find((row) => row.line === editLine);

  const choose = async (file: File) => {
    if (inProgress.current) return;
    inProgress.current = true;
    setPhase("reading");
    setFileName(file.name);
    setMessage("");
    setDrafts(null);
    setFoundCodes([]);
    setDone(null);
    setEditLine(null);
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
      setMessage(`Could not prepare the import. ${friendlyError(error)}`);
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

  const ready = !!result?.newEmployees.length && (result.missingTeams.size === 0 || confirmedTeams);
  const confirm = async () => {
    if (!result || !drafts || !ready || inProgress.current) return;
    inProgress.current = true;
    setPhase("saving");
    setMessage("");
    setProgress("Checking team names…");
    let teamsCreated = 0;
    const failed: string[] = [];
    let added = 0;
    let skipped = 0;
    try {
      const freshTeams = await fetchTeams(site.id);
      setKnownTeams(freshTeams);
      const fresh = validateImport(drafts, existingCodes, freshTeams);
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
      const records = fresh.newEmployees.flatMap(({ employee, missingTeamKey }) => {
        if (!employee) return [];
        const team = missingTeamKey ? byName.get(missingTeamKey) : undefined;
        if (missingTeamKey && !team)
          throw new Error(
            "A team could not be matched after creation. Review the site’s teams and try again.",
          );
        return [{ ...employee, team_id: team?.id ?? employee.team_id, site_id: site.id }];
      });

      for (let start = 0; start < records.length; start += INSERT_BATCH) {
        const batch = records.slice(start, start + INSERT_BATCH);
        setProgress(`Saving employees (${start} of ${records.length})…`);
        try {
          const saved = unwrap(
            await supabase
              .from("employees")
              .upsert(batch, { onConflict: "employee_code", ignoreDuplicates: true })
              .select("employee_code"),
          );
          added += saved.length;
          skipped += batch.length - saved.length;
        } catch (error) {
          failed.push(
            `Employee IDs ${batch[0]?.employee_code}–${batch.at(-1)?.employee_code}: ${friendlyError(error)}`,
          );
        }
      }
      setDone({
        added,
        skipped: skipped + fresh.existingCount,
        invalid: fresh.invalidCount,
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
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" className="h-10">
            <a href={`${import.meta.env.BASE_URL}simex-employees-template.xlsx`} download>
              <Download className="size-4" aria-hidden="true" /> Excel template
            </a>
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-10"
            onClick={() =>
              downloadBlob(
                new Blob([toCsv([IMPORT_HEADERS])], { type: "text/csv" }),
                "simex-employees-template.csv",
              )
            }
          >
            <Download className="size-4" aria-hidden="true" /> CSV template
          </Button>
        </div>
        <Field
          label="Spreadsheet file"
          htmlFor="import-file"
          hint={fileName || "Excel (.xlsx) or CSV"}
        >
          <input
            id="import-file"
            type="file"
            accept=".xlsx,.csv"
            disabled={busy}
            className="w-full text-sm file:mr-3 file:h-11 file:rounded-md file:border file:bg-card file:px-4 file:text-sm file:font-medium"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void choose(file);
            }}
          />
        </Field>
        {message ? (
          <p role="alert" className="text-sm text-destructive">
            {message}
          </p>
        ) : null}
        {busy ? (
          <p role="status" className="text-sm">
            {progress ||
              (phase === "reading"
                ? "Reading spreadsheet and checking employee IDs…"
                : "Checking employee ID…")}
          </p>
        ) : null}
        {done ? (
          <div role="status" className="grid gap-1 rounded-md border bg-muted p-3 text-sm">
            <p className="font-medium">
              {done.added} employees added. {done.teamsCreated} teams created.
            </p>
            <p>
              {done.skipped} existing employees skipped. {done.invalid} invalid rows skipped.
            </p>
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
            <dl className="grid grid-cols-2 gap-2 rounded-md border p-3 sm:grid-cols-5">
              {[
                ["Total employees", result.entries.length],
                ["New employees", result.newEmployees.length],
                ["Existing employees", result.existingCount],
                ["Invalid records", result.invalidCount],
                ["Missing teams", result.missingTeams.size],
              ].map(([label, count]) => (
                <div key={label}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="text-lg font-semibold">{count}</dd>
                </div>
              ))}
            </dl>
            {result.invalidCount || result.existingCount ? (
              <p className="text-muted-foreground">
                Existing employees and any remaining invalid rows will be skipped.
              </p>
            ) : null}
            {result.missingTeams.size > 0 ? (
              <div className="grid gap-2 rounded-md border p-3">
                <p className="font-medium">Teams to create at this site</p>
                <ul className="max-h-28 list-inside list-disc overflow-auto break-words text-muted-foreground">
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
                busy={busy}
                onCancel={() => setEditLine(null)}
                onSave={(values) => void saveEdit(editing, values)}
              />
            ) : (
              <>
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <Field label="Show records" htmlFor="import-filter">
                    <select
                      id="import-filter"
                      className={inputClass}
                      value={filter}
                      onChange={(event) => {
                        setFilter(event.target.value as Filter);
                        setPage(0);
                      }}
                    >
                      <option value="all">All records</option>
                      <option value="invalid">Invalid records</option>
                      <option value="new">New employees</option>
                      <option value="existing">Existing employees</option>
                    </select>
                  </Field>
                  {result.invalidCount > 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() =>
                        downloadBlob(
                          new Blob(
                            [
                              toCsv([
                                ["Line", "Problem"],
                                ...result.entries
                                  .filter((row) => row.status === "invalid")
                                  .map((row) => [row.line, row.problems.join(" ")]),
                              ]),
                            ],
                            { type: "text/csv" },
                          ),
                          "simex-import-problems.csv",
                        )
                      }
                    >
                      Download problem list
                    </Button>
                  ) : null}
                </div>
                {filtered.length ? (
                  <ul className="divide-y rounded-md border">
                    {filtered
                      .slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)
                      .map((row) => (
                        <li key={row.line} className="flex items-start justify-between gap-2 p-3">
                          <div className="min-w-0 break-words">
                            <p className="font-medium">{row.values.Name || "Missing name"}</p>
                            <p className="text-muted-foreground">
                              Line {row.line} · {row.values["Employee ID"] || "Missing ID"}
                              {row.employee
                                ? ` · ${TYPE_LABEL[row.employee.employment_type]} · ${row.teamName || "Unassigned"}${row.missingTeamKey ? " (new team)" : ""}`
                                : ""}
                            </p>
                            {row.status === "existing" ? (
                              <p>Already exists. This record will be skipped.</p>
                            ) : null}
                            {row.problems.length > 0 ? (
                              <p className="text-destructive">{row.problems.join(" ")}</p>
                            ) : null}
                          </div>
                          {row.status !== "existing" ? (
                            <Button
                              type="button"
                              variant="outline"
                              className="h-11 shrink-0"
                              aria-label={`Edit line ${row.line}`}
                              disabled={busy}
                              onClick={() => setEditLine(row.line)}
                            >
                              Edit
                            </Button>
                          ) : null}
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
          {!done ? (
            <Button
              type="button"
              className="h-11"
              disabled={busy || !!editing || !ready}
              onClick={() => void confirm()}
            >
              {phase === "saving"
                ? "Importing…"
                : `Import ${result?.newEmployees.length ?? 0} employees`}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditImportRow({
  entry,
  busy,
  onCancel,
  onSave,
}: {
  entry: ImportEntry;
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
