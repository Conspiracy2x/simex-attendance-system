import type { SalaryImportOutcome } from "@/lib/payroll/api";
import { useMemo, useRef, useState } from "react";

import { ImportCounts, ImportFile, ImportStage, ImportTemplate } from "@/components/ui/import-file";
import { Button } from "@/components/ui/button";
import {
  downloadSkippedImport,
  matchesImportFilter,
  duplicateImportKeys,
  importSelection,
  updateImportSelection,
  type ImportFilter,
  type SkippedImportRow,
} from "@/lib/import-review";
import { normalizeEmploymentType, type EmploymentType } from "@/lib/employee-import";
import type { Json } from "@/integrations/supabase/types";
import {
  matchPayrollImport,
  readHistoricalSheet,
  readSalaryStructures,
  STANDARD_HISTORICAL_COLUMNS,
  STRUCTURE_HEADERS,
  type HistoricalColumns,
  type EmployeeMatch,
} from "@/lib/payroll/import-preview";
import { PAYROLL_CATEGORIES, PAYROLL_METHODS } from "@/lib/payroll/calculation";
import { formatMoney, parseMoney } from "@/lib/payroll/money";
import {
  downloadPayrollTemplate,
  MAX_WORKBOOK_BYTES,
  legacySalaryColumns,
  previewSylhetWorkbook,
  readPayrollWorkbook,
} from "@/lib/payroll/workbook";
import { ImportBulkSelection, ImportIssues, ImportReviewControls } from "./import-review-controls";
import { inputClass } from "./ui";

type Candidate = {
  key: string;
  name: string;
  code: string;
  designation?: string;
  issues: string[];
  payload: Record<string, Json>;
};
type Mode = "structures" | "historical";
export type NewImportEmployee = {
  name: string;
  code: string;
  type: EmploymentType;
  designation: string;
  staffType: string;
};
type StructureRow = ReturnType<typeof readSalaryStructures>[number];
type StructureHeader = (typeof STRUCTURE_HEADERS)[number];

function structureCandidate(row: StructureRow): Candidate {
  return {
    key: `Structure row ${row.line}`,
    name: row.name,
    code: row.code,
    issues: row.issues,
    payload: {
      code: row.code,
      category: row.category,
      method: row.method,
      customBasis: row.customBasis || null,
      effectiveFrom: row.effectiveDate,
      monthlyBasic: encode(row.monthlyBasic),
      ...(row.overtimeEligible === null ? {} : { overtimeEligible: row.overtimeEligible }),
      monthlyMinutes: row.monthlyMinutes,
      salaryDays: row.salaryDays,
      standardDailyMinutes: row.standardDailyMinutes,
      hourlyRate: encode(row.hourlyRate),
      dailyRate: encode(row.dailyRate),
      overtimeRate: encode(row.overtimeRate),
      allowances: Object.entries({ Food: row.food, Mobile: row.mobile, Other: row.other }).flatMap(
        ([id, value]) =>
          value === null ? [] : [{ id, basis: "monthly", amount: value.toString() }],
      ),
      sourceLine: row.line,
    },
  };
}

function structureFields(candidate: Candidate): Record<StructureHeader, string> {
  const { payload } = candidate;
  const money = (value: Json | undefined) =>
    typeof value === "string" ? formatMoney(BigInt(value)) : "";
  const hours = (value: Json | undefined) => (typeof value === "number" ? String(value / 60) : "");
  const allowance = (id: string) =>
    Array.isArray(payload["allowances"])
      ? payload["allowances"].find(
          (item): item is Record<string, Json> =>
            !!item && !Array.isArray(item) && typeof item === "object" && item["id"] === id,
        )?.["amount"]
      : undefined;
  return {
    "Employee ID": candidate.code,
    Name: candidate.name,
    Category: String(payload["category"] ?? ""),
    Method: String(payload["method"] ?? ""),
    "Custom basis": String(payload["customBasis"] ?? ""),
    "Monthly Basic": money(payload["monthlyBasic"]),
    "Monthly Hours": hours(payload["monthlyMinutes"]),
    "Monthly Salary Days": String(payload["salaryDays"] ?? ""),
    "Daily Hours": hours(payload["standardDailyMinutes"]),
    "Hourly Rate": money(payload["hourlyRate"]),
    "Daily Rate": money(payload["dailyRate"]),
    "Overtime Rate": money(payload["overtimeRate"]),
    "Food Allowance": money(allowance("Food")),
    "Mobile Allowance": money(allowance("Mobile")),
    "Other Allowance": money(allowance("Other")),
    "Effective Date": String(payload["effectiveFrom"] ?? ""),
    "Overtime Eligible":
      typeof payload["overtimeEligible"] === "boolean"
        ? payload["overtimeEligible"]
          ? "Yes"
          : "No"
        : "",
  };
}

const encode = (value: bigint | null) => value?.toString() ?? null;

const historicalFields = {
  code: "Employee ID",
  name: "Name",
  designation: "Designation",
  totalHours: "Total hours",
  basic: "Basic earnings",
  gross: "Gross",
  net: "Net payable",
  food: "Food",
  mobile: "Mobile",
  other: "Other allowance",
  advance: "Advance",
  absence: "Absence",
  deductions: "Other deductions",
  firstDay: "First daily hours column",
} as const;

function excelColumn(input: string) {
  const column = input.toUpperCase().trim();
  if (!/^[A-Z]{1,2}$/.test(column)) throw new Error("Use Excel column letters such as B or AK.");
  return [...column].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

function historicalValues(row: Candidate, edit: { gross?: string; net?: string } = {}) {
  const values = { ...row.payload };
  const amounts = (["gross", "net"] as const).map((key) => {
    const label = key === "gross" ? "gross pay" : "net payable";
    const raw = edit[key] === undefined ? values[key] : parseMoney(edit[key]).toString();
    if (typeof raw !== "string" || !/^\d{1,14}$/.test(raw))
      throw new Error(`Enter a nonnegative amount for ${label}.`);
    values[key] = raw;
    return BigInt(raw);
  });
  if (amounts[1]! > amounts[0]!) throw new Error("Net payable cannot exceed gross pay.");
  for (const key of ["basic", "food", "mobile", "other", "absence", "deductions", "advance"]) {
    const value = values[key];
    if (value != null && (typeof value !== "string" || !/^\d{1,14}$/.test(value)))
      throw new Error(`Correct the ${key} amount in the workbook and upload it again.`);
  }
  if (
    Array.isArray(values["dailyHours"]) &&
    values["dailyHours"].some((hour) => typeof hour === "number" && hour > 24)
  )
    throw new Error("Correct daily hours above 24 in the workbook and upload it again.");
  return { ...values, reviewFlags: row.issues };
}

export function PayrollImport({
  employees,
  submit,
  submitPartial,
  createEmployee,
  currentMonth,
  canImportStructures,
}: {
  employees: EmployeeMatch[];
  submit: (operation: string, payload: Record<string, Json>) => Promise<void>;
  submitPartial: (payload: Record<string, Json>) => Promise<SalaryImportOutcome[]>;
  createEmployee: ((draft: NewImportEmployee) => Promise<EmployeeMatch>) | undefined;
  currentMonth: string;
  canImportStructures: boolean;
}) {
  const [workbook, setWorkbook] = useState<File | null>(null);
  const [sheetChoices, setSheetChoices] = useState<string[]>([]);
  const [legacySheet, setLegacySheet] = useState("");
  const [sourceMonth, setSourceMonth] = useState("");
  const [snapshotReview, setSnapshotReview] = useState(false);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState("");
  const [search, setSearch] = useState("");
  const [outcome, setOutcome] = useState<{ saved: number; skipped: number; failed: number } | null>(
    null,
  );
  const [editing, setEditing] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>(canImportStructures ? "structures" : "historical");
  const [custom, setCustom] = useState(false);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [firstDataRow, setFirstDataRow] = useState("2");
  const [manualCodes, setManualCodes] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<Candidate[]>([]);
  const [fingerprint, setFingerprint] = useState("");
  const [matches, setMatches] = useState<Record<string, string>>({});
  const [edits, setEdits] = useState<Record<string, { gross?: string; net?: string }>>({});
  const [excluded, setExcluded] = useState<Record<string, boolean>>({});
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState<ImportFilter>("all");
  const [validOnly, setValidOnly] = useState(false);
  const [serverIssues, setServerIssues] = useState<Record<string, string>>({});
  const [confirmedCount, setConfirmedCount] = useState(0);
  const [partialStarted, setPartialStarted] = useState(false);
  const [historicalMonth, setHistoricalMonth] = useState("");
  const [defaultEffectiveDate, setDefaultEffectiveDate] = useState("");
  const [creating, setCreating] = useState<string | null>(null);
  const [creationError, setCreationError] = useState("");
  const [createdEmployees, setCreatedEmployees] = useState<EmployeeMatch[]>([]);
  const [completedSkips, setCompletedSkips] = useState<SkippedImportRow[]>([]);
  const inProgress = useRef(false);
  const [message, setMessage] = useState("");
  const roster = useMemo(
    () => [
      ...new Map([...employees, ...createdEmployees].map((person) => [person.id, person])).values(),
    ],
    [employees, createdEmployees],
  );
  const reviewRows = useMemo(() => {
    const links = matchPayrollImport(
      rows.map(({ key, name, code }) => ({
        name,
        code,
        ...(matches[key] ? { confirmation: matches[key] } : {}),
      })),
      roster,
    );
    const used = new Set<string>();
    return rows.map((row, index) => {
      const link = links[index]!;
      let problem = mode === "structures" ? row.issues.join(" ") : "";
      if (mode === "historical") {
        try {
          historicalValues(row, edits[row.key]);
        } catch (error) {
          problem = error instanceof Error ? error.message : "Check this row’s salary amounts.";
        }
      }
      const matchedId = link.matched?.id;
      if (!excluded[row.key] && matchedId && !problem) {
        if (used.has(matchedId))
          problem = "This employee already has another valid row in the workbook.";
        else used.add(matchedId);
      }
      return { row, link, problem, matched: !!matchedId, invalid: !!problem };
    });
  }, [rows, matches, roster, mode, edits, excluded]);

  const duplicateEmployees = duplicateImportKeys(
    reviewRows.flatMap(({ link }) => (link.matched ? [link.matched.id] : [])),
  );
  const preview = reviewRows.map((entry) => ({
    ...entry,
    key: entry.row.key,
    invalid: entry.invalid || !!serverIssues[entry.row.key],
    excluded: !!excluded[entry.row.key],
    duplicate: !!entry.link.matched && duplicateEmployees.has(entry.link.matched.id),
  }));
  const selectionRows = preview.map((entry) => ({
    ...entry,
    valid: entry.matched && !entry.invalid && (!entry.duplicate || !entry.excluded),
  }));
  const visible = selectionRows.filter(
    (entry) =>
      matchesImportFilter(filter, entry) &&
      `${entry.row.name} ${entry.row.code} ${entry.link.matched?.name ?? ""}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const matchingKeys = new Set(visible.map(({ key }) => key));
  const effectiveExclusions = new Set(
    selectionRows.filter((entry) => entry.excluded).map(({ key }) => key),
  );
  const date = new Date(`${currentMonth}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - 1);
  const lastMonth = date.toISOString().slice(0, 7);
  const lastPage = Math.max(0, Math.ceil(visible.length / 15) - 1);
  const pageIndex = Math.min(page, lastPage);
  const selected = reviewRows.filter(({ row }) => !excluded[row.key]);
  const ready = selected.filter(({ matched, invalid }) => matched && !invalid);
  const unresolved = selected.filter(({ matched }) => !matched).length;
  const invalidSettings = selected.filter(({ invalid }) => invalid).length;
  const skipped = reviewRows.flatMap(({ row, matched, problem }) => {
    const reason = excluded[row.key]
      ? "Excluded in the preview."
      : problem || (!matched ? "No employee match was confirmed." : "");
    return reason ? [{ row: row.key, code: row.code, name: row.name, reason }] : [];
  });
  const blockers = [
    snapshotReview
      ? "This is an export of saved payroll. It can be reviewed here, but cannot be imported again."
      : null,
    sourceMonth && mode === "historical" && sourceMonth !== historicalMonth
      ? `This worksheet is dated ${sourceMonth}. Choose the matching closed payroll month.`
      : null,
    !ready.length ? "Include at least one valid salary row." : null,
    ready.length > 2000 ? "Select at most 2,000 valid rows per import." : null,
    !validOnly && (unresolved || invalidSettings)
      ? "Resolve or exclude unmatched rows and errors, or turn on Import valid rows only."
      : null,
    mode === "structures" && !canImportStructures
      ? "You need permission to manage salary structures to import this workbook."
      : null,
    mode === "historical" && (!historicalMonth || historicalMonth >= currentMonth)
      ? "Choose a completed month for historical payroll."
      : null,
    editing || creating ? "Save or close the row you are editing." : null,
    !reviewed ? "Check the box to confirm that you reviewed the matches and amounts." : null,
  ].filter(Boolean);

  async function load(file: File, chosenSheet = "") {
    if (inProgress.current) return;
    inProgress.current = true;
    setBusy(true);
    setWorkbook(file);
    setReading(true);
    setSourceMonth("");
    setSnapshotReview(false);
    setFileError("");
    setSearch("");
    setOutcome(null);
    setRows([]);
    setCompletedSkips([]);
    setFilter("all");
    setCreating(null);
    setMessage("");
    try {
      const contents = await file.arrayBuffer();
      const sheets = readPayrollWorkbook(
        new Uint8Array(contents),
        mode === "historical" ? "salary" : "structures",
      );
      const legacy = [...sheets.keys()].filter((name) => /^salary count by day\b/i.test(name));
      setSheetChoices(legacy);
      setLegacySheet(chosenSheet);
      if (legacy.length && !chosenSheet) return;
      const candidates: Candidate[] = [];
      const exported = mode === "historical" && sheets.has("Monthly Salary");
      setSnapshotReview(exported);
      const first = chosenSheet ? sheets.get(chosenSheet) : sheets.values().next().value;
      const overrides = custom
        ? Object.fromEntries(
            Object.entries(mapping)
              .filter(([, column]) => column.trim())
              .map(([key, column]) => [key, excelColumn(column)]),
          )
        : {};
      if (mode === "structures" && first) {
        candidates.push(
          ...readSalaryStructures(first, overrides, defaultEffectiveDate).map(structureCandidate),
        );
      } else if (first) {
        const reference = custom
          ? []
          : previewSylhetWorkbook(sheets).filter((sheet) => sheet.available);
        const layout: HistoricalColumns =
          chosenSheet || exported
            ? legacySalaryColumns(first, exported)
            : { ...STANDARD_HISTORICAL_COLUMNS };
        setSourceMonth(layout.sourceMonth ?? "");
        if (custom) {
          const row = Number(firstDataRow);
          if (!Number.isInteger(row) || row < 1 || row > 20000)
            throw new Error("Enter a valid first data row.");
          for (const key of ["name", "basic", "gross", "net"]) {
            if (!(key in overrides))
              throw new Error("Map Name, Basic earnings, Gross and Net payable.");
          }
          for (const key of Object.keys(layout))
            delete (layout as unknown as Record<string, number>)[key];
          Object.assign(layout, overrides, {
            firstRow: row - 1,
            dayCount: "firstDay" in overrides ? 31 : 0,
          });
        }
        const groups = reference.length
          ? reference
          : [
              {
                sheet: chosenSheet || "Salary History",
                rows: readHistoricalSheet(first, layout),
                difference: null,
              },
            ];
        for (const group of groups) {
          for (const row of group.rows) {
            candidates.push({
              key: `${group.sheet} row ${row.line}`,
              name: row.name,
              code: row.code,
              issues: row.issues,
              designation: row.designation,
              payload: {
                code: row.code,
                gross: encode(row.gross),
                net: encode(row.net),
                basic: encode(row.basic),
                food: encode(row.food),
                mobile: encode(row.mobile),
                other: encode(row.other),
                absence: encode(row.absence),
                deductions: encode(row.deductions),
                advance: encode(row.advance),
                totalHours: row.totalHours,
                dailyHours: row.dailyHours,
                ...(row.dailyEarnings
                  ? {
                      dailyEarnings: row.dailyEarnings.map(encode),
                      earningsBasis: "imported_daily_source",
                    }
                  : {}),
                overtime: encode(row.overtime),
                monthlyBasic: encode(row.monthlyBasic),
                dailyRate: encode(row.dailyRate),
                hourlyRate: encode(row.hourlyRate),
                overtimeRate: encode(row.overtimeRate),
                workingDays: row.workingDays,
                overtimeHours: row.overtimeHours,
                sourceCategory: row.category,
                grossDifference: encode(row.grossDifference),
                netDifference: encode(row.netDifference),
                sourceSheet: group.sheet,
                sourceLine: row.line,
              },
            });
          }
        }
        const differing = reference.filter(
          (group) => group.difference !== null && group.difference !== 0n,
        );
        if (differing.length)
          setMessage(
            `Sheet totals need reconciliation in ${differing.map((group) => group.sheet).join(", ")}.`,
          );
      }
      setFingerprint(
        Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", contents)), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join(""),
      );
      setServerIssues({});
      setConfirmedCount(0);
      setPartialStarted(false);
      setRows(candidates);
      setMatches({});
      setManualCodes({});
      setEdits({});
      setExcluded({});
      setEditing(null);
      setReviewed(false);
      setPage(0);
      if (!candidates.length)
        setFileError("No salary rows were detected. Check the template or selected import type.");
    } catch (error) {
      setFileError(error instanceof Error ? error.message : "Unable to read the salary workbook.");
    } finally {
      inProgress.current = false;
      setReading(false);
      setBusy(false);
    }
  }

  function clearFile() {
    setRows([]);
    setServerIssues({});
    setConfirmedCount(0);
    setPartialStarted(false);
    setWorkbook(null);
    setSheetChoices([]);
    setLegacySheet("");
    setSourceMonth("");
    setSnapshotReview(false);
    setFileError("");
    setMessage("");
    setCompletedSkips([]);
    setOutcome(null);
    setReviewed(false);
  }

  function fixStructure(row: Candidate, data: FormData) {
    const [edited] = readSalaryStructures([
      STRUCTURE_HEADERS.map((value) => ({ value })),
      STRUCTURE_HEADERS.map((header) => ({
        value: String(data.get(`${row.key}:${header}`) ?? ""),
      })),
    ]);
    if (!edited) {
      setMessage("Enter the salary information before saving this row.");
      return;
    }
    const next = structureCandidate({ ...edited, line: Number(row.payload["sourceLine"]) });
    setRows((previous) =>
      previous.map((candidate) => (candidate.key === row.key ? next : candidate)),
    );
    if (next.name !== row.name || next.code !== row.code) {
      setMatches((previous) => ({ ...previous, [row.key]: "" }));
      setManualCodes((previous) => ({ ...previous, [row.key]: "" }));
    }
    setReviewed(false);
    setEditing(null);
    setMessage(
      next.issues.length
        ? "Changes saved. Review the remaining issues on the row."
        : "Salary details corrected. Review the employee match before importing.",
    );
  }

  async function saveEmployee(row: Candidate, data: FormData) {
    if (!createEmployee || inProgress.current || (mode === "structures" && !canImportStructures))
      return;
    const field = (key: string) => String(data.get(`${row.key}:new:${key}`) ?? "").trim();
    const code = field("code");
    const name = field("name");
    const type = normalizeEmploymentType(field("type"));
    if (!code || code.length > 30 || !name || name.length > 120 || !type) {
      setCreationError(
        "Enter a unique employee code (up to 30 characters), a name (up to 120), and an employment type.",
      );
      return;
    }
    inProgress.current = true;
    setBusy(true);
    setCreationError("");
    setMessage("");
    try {
      const employee = await createEmployee({
        code,
        name,
        type,
        designation: field("designation"),
        staffType: field("staffType"),
      });
      setCreatedEmployees((before) => [...before, employee]);
      setMatches((before) => ({ ...before, [row.key]: employee.id }));
      setReviewed(false);
      setCreating(null);
      setMessage(
        `${employee.name} was created and matched. Review their salary row before importing.`,
      );
    } catch (error) {
      setCreationError(error instanceof Error ? error.message : "Unable to create the employee.");
    } finally {
      inProgress.current = false;
      setBusy(false);
    }
  }

  async function confirm() {
    if (blockers.length || inProgress.current) return;
    inProgress.current = true;
    setBusy(true);
    setMessage("");
    try {
      const batch = ready.map(({ row, link }) => {
        const values = mode === "historical" ? historicalValues(row, edits[row.key]) : row.payload;
        return { ...values, employeeId: link.matched!.id, matchConfirmed: !!matches[row.key] };
      });
      const payload = {
        mode,
        fingerprint,
        reviewed: true,
        month: mode === "historical" ? `${historicalMonth}-01` : null,
      };
      if (!validOnly && !partialStarted) {
        await submit("import", { ...payload, rows: batch });
        setCompletedSkips(skipped);
        setRows([]);
        setReviewed(false);
        setOutcome({ saved: batch.length, skipped: skipped.length, failed: 0 });
        setMessage(`Imported ${batch.length} salary records. ${skipped.length} rows skipped.`);
        return;
      }
      setPartialStarted(true);
      const completed = new Set<string>();
      const failures: Record<string, string> = {};
      let interrupted = false;
      for (let offset = 0; offset < batch.length; offset += 50) {
        try {
          const items = batch.slice(offset, offset + 50);
          const results = await submitPartial({ ...payload, rows: items });
          if (results.length !== items.length)
            throw new Error("The server did not confirm all rows.");
          for (const result of results) {
            const key = ready[offset + result.index]?.row.key;
            if (!key || result.index < 0 || result.index >= items.length)
              throw new Error("The server returned an unexpected row.");
            if (result.status === "saved" || result.status === "already_saved") completed.add(key);
            else failures[key] = result.reason ?? "Review this salary row and try again.";
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : "Connection interrupted.";
          for (const { row } of ready.slice(offset)) failures[row.key] = reason;
          interrupted = true;
          break;
        }
      }
      const totalSaved = confirmedCount + completed.size;
      setConfirmedCount(totalSaved);
      setServerIssues(failures);
      setCompletedSkips([
        ...skipped,
        ...ready.flatMap(({ row }) =>
          failures[row.key]
            ? [{ row: row.key, code: row.code, name: row.name, reason: failures[row.key]! }]
            : [],
        ),
      ]);
      setRows((current) =>
        Object.keys(failures).length ? current.filter((row) => !completed.has(row.key)) : [],
      );
      setReviewed(false);
      setPage(0);
      setFilter("all");
      setOutcome({
        saved: totalSaved,
        skipped: skipped.length,
        failed: Object.keys(failures).length,
      });
      setMessage(
        interrupted
          ? `${totalSaved} records confirmed so far. The import stopped. Retry the remaining rows to check uncertain results.`
          : Object.keys(failures).length
            ? `${totalSaved} records confirmed. Correct or exclude the remaining rows and retry.`
            : `Imported ${totalSaved} salary records. ${skipped.length} rows skipped.`,
      );
    } catch (error) {
      setOutcome({ saved: 0, skipped: skipped.length, failed: ready.length });
      const detail = error instanceof Error ? error.message : "";
      setMessage(
        /duplicate key value|already exists/i.test(detail)
          ? "This workbook or one of its employee salary records was already imported. No salary rows were saved. Exclude the existing records or upload a workbook with only new records."
          : detail || "Unable to import payroll. Check your connection and try again.",
      );
    } finally {
      inProgress.current = false;
      setBusy(false);
    }
  }

  const money = (candidate: Candidate, key: "gross" | "net") => {
    const raw = candidate.payload[key];
    return edits[candidate.key]?.[key] ?? (typeof raw === "string" ? formatMoney(BigInt(raw)) : "");
  };

  async function downloadTemplate(template: Mode) {
    try {
      await downloadPayrollTemplate(template);
    } catch {
      setMessage("Unable to download the salary template. Try again.");
    }
  }

  return (
    <details className="rounded-lg border bg-card p-3">
      <summary className="cursor-pointer py-1 font-medium">Import Excel workbook</summary>
      <div className="mt-2 grid min-w-0 gap-3">
        <ImportStage
          step={
            outcome && !outcome.failed
              ? "Import results"
              : rows.length
                ? blockers.length
                  ? "Review and validate"
                  : "Confirm import"
                : mode === "historical" && !historicalMonth
                  ? "Setup"
                  : "Upload"
          }
        />
        <div className="grid min-w-0 gap-2 sm:grid-cols-2">
          <label className="grid gap-1 text-sm">
            Import type
            <select
              className={inputClass}
              value={mode}
              disabled={busy}
              onChange={(event) => {
                setMode(event.target.value as Mode);
                clearFile();
              }}
            >
              {canImportStructures && <option value="structures">Salary structures</option>}
              <option value="historical">Historical salary</option>
            </select>
          </label>
          {mode === "historical" && (
            <label className="grid gap-1 text-sm">
              Historical month
              <input
                type="month"
                className={inputClass}
                max={lastMonth}
                value={historicalMonth}
                disabled={busy}
                onChange={(event) => {
                  setHistoricalMonth(event.target.value);
                  setReviewed(false);
                }}
              />
            </label>
          )}
          {mode === "structures" && (
            <label className="grid gap-1 text-sm">
              Effective date for blank rows
              <input
                type="date"
                className={inputClass}
                value={defaultEffectiveDate}
                disabled={busy || !!workbook}
                onChange={(event) => setDefaultEffectiveDate(event.target.value)}
              />
              <span className="text-xs text-muted-foreground">
                Optional. Set it before choosing the workbook. Dates already in the file take
                precedence.
              </span>
            </label>
          )}
        </div>
        <ImportTemplate
          name={mode === "historical" ? "Salary history template" : "Salary structure template"}
          description={
            mode === "historical"
              ? "Monthly earnings and take-home totals for a completed month."
              : "Employee IDs, salary rates and effective dates."
          }
          onDownload={() => void downloadTemplate(mode)}
          disabled={busy}
        />
        <ImportFile
          title="Salary Excel workbook"
          description="Match and review employee salaries before importing."
          maxBytes={MAX_WORKBOOK_BYTES}
          file={workbook}
          records={
            rows.length ||
            (outcome && !outcome.failed ? outcome.saved + outcome.skipped : undefined)
          }
          state={
            reading
              ? "reading"
              : fileError
                ? "error"
                : rows.length || outcome
                  ? "reviewed"
                  : undefined
          }
          error={fileError}
          disabled={busy}
          onSelect={(file) => void load(file)}
          onRemove={clearFile}
        />
      </div>
      {workbook && sheetChoices.length > 0 && (
        <label className="mt-3 grid gap-1 text-sm">
          Salary worksheet
          <select
            className={inputClass}
            value={legacySheet}
            disabled={busy}
            onChange={(event) => void load(workbook, event.target.value)}
          >
            <option value="">Choose the salary worksheet</option>
            {sheetChoices.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
          <span className="text-xs text-muted-foreground">
            Only the selected salary worksheet will be reviewed.
          </span>
        </label>
      )}
      {!busy && (
        <details className="mt-3 rounded border p-2">
          <summary className="cursor-pointer text-sm">Custom worksheet columns</summary>
          <label className="mt-2 flex gap-2 text-sm">
            <input
              type="checkbox"
              checked={custom}
              onChange={(event) => setCustom(event.target.checked)}
            />{" "}
            Match columns on the first worksheet
          </label>
          {custom && (
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {(mode === "structures"
                ? STRUCTURE_HEADERS.map((key) => [key, key])
                : Object.entries(historicalFields)
              ).map(([key, title]) => (
                <label className="grid gap-1 text-sm" key={key}>
                  {title}
                  <input
                    className={inputClass}
                    placeholder="Excel column"
                    value={mapping[key ?? ""] ?? ""}
                    onChange={(event) =>
                      setMapping({ ...mapping, [key ?? ""]: event.target.value })
                    }
                  />
                </label>
              ))}
              {mode === "historical" && (
                <label className="grid gap-1 text-sm">
                  First data row
                  <input
                    className={inputClass}
                    type="number"
                    min="1"
                    value={firstDataRow}
                    onChange={(event) => setFirstDataRow(event.target.value)}
                  />
                </label>
              )}
            </div>
          )}
          {workbook && (
            <div className="mt-3 grid gap-1">
              <Button
                variant="outline"
                className="justify-self-start"
                onClick={() => void load(workbook, legacySheet)}
              >
                Apply column matches
              </Button>
              <p className="text-xs text-muted-foreground">
                Changing columns reloads the same workbook. Review the new matches and edits.
              </p>
            </div>
          )}
        </details>
      )}
      {message && (
        <p role="status" className="mt-3 text-sm">
          {message}
        </p>
      )}
      {rows.length > 0 && (
        <form
          className="mt-3 grid min-w-0 gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void confirm();
          }}
        >
          <ImportIssues
            issues={selected.map(
              ({ problem, matched }) => problem || (matched ? "" : "No employee matched this row."),
            )}
          />
          <ImportReviewControls
            counts={{
              total: reviewRows.length,
              duplicates: selectionRows.filter(({ duplicate }) => duplicate).length,
              skipped: skipped.length,
              matched: reviewRows.filter(({ matched }) => matched).length,
              unmatched: reviewRows.filter(({ matched }) => !matched).length,
              invalid: selectionRows.filter(({ invalid }) => invalid).length,
              ready: selectionRows.filter(({ valid }) => valid).length,
            }}
            filter={filter}
            onFilter={(value) => {
              setFilter(value);
              setPage(0);
            }}
            validOnly={validOnly}
            onValidOnly={(value) => {
              setValidOnly(value);
              setReviewed(false);
            }}
            onExclude={(kind) => {
              setExcluded((before) => ({
                ...before,
                ...Object.fromEntries(
                  reviewRows
                    .filter((entry) => matchesImportFilter(kind, entry))
                    .map(({ row }) => [row.key, true]),
                ),
              }));
              setReviewed(false);
            }}
            onInclude={() => {
              setExcluded({});
              setReviewed(false);
            }}
            disabled={busy || !!editing || !!creating}
          />
          <ImportBulkSelection
            counts={importSelection(selectionRows, matchingKeys, effectiveExclusions)}
            disabled={busy || !!editing || !!creating}
            onAction={(action) => {
              const next = updateImportSelection(
                selectionRows,
                matchingKeys,
                effectiveExclusions,
                action,
              );
              setExcluded(Object.fromEntries([...next].map((key) => [key, true])));
              setReviewed(false);
            }}
          />
          {skipped.length > 0 && (
            <Button
              type="button"
              variant="outline"
              className="w-fit"
              onClick={() => downloadSkippedImport(skipped, "salary")}
            >
              Download skipped rows
            </Button>
          )}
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
          {!visible.length && (
            <p className="text-sm text-muted-foreground">No rows match this filter.</p>
          )}
          {visible.slice(pageIndex * 15, pageIndex * 15 + 15).map(({ row, link, problem }) => {
            return (
              <div
                className="grid min-w-0 gap-2 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
                key={row.key}
              >
                <span className="break-words text-sm font-medium">
                  {row.name || row.code} · {row.key}
                </span>
                <label className="text-sm">
                  <input
                    type="checkbox"
                    checked={!excluded[row.key]}
                    disabled={busy}
                    onChange={(event) => {
                      setExcluded({ ...excluded, [row.key]: !event.target.checked });
                      if (editing === row.key) setEditing(null);
                      if (creating === row.key) setCreating(null);
                      setReviewed(false);
                    }}
                  />{" "}
                  Include row
                </label>
                {!excluded[row.key] && (
                  <>
                    <label className="grid gap-1 text-sm">
                      Employee match
                      <select
                        className={inputClass}
                        aria-label="Employee match"
                        value={matches[row.key] || link.matched?.id || ""}
                        disabled={busy || creating === row.key}
                        onChange={(event) => {
                          setMatches({ ...matches, [row.key]: event.target.value });
                          setReviewed(false);
                        }}
                      >
                        <option value="">Choose an employee</option>
                        {[
                          ...new Map(
                            [
                              ...(link?.suggestions ?? []),
                              ...(link?.matched ? [link.matched] : []),
                            ].map((worker) => [worker.id, worker]),
                          ).values(),
                        ].map((worker) => (
                          <option value={worker.id} key={worker.id}>
                            {worker.name} · {worker.code}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="grid gap-1 text-sm">
                      Match a different employee code
                      <input
                        className={inputClass}
                        value={manualCodes[row.key] ?? ""}
                        disabled={busy || creating === row.key}
                        onChange={(event) => {
                          setManualCodes({ ...manualCodes, [row.key]: event.target.value });
                          setReviewed(false);
                        }}
                        onBlur={() => {
                          const code = manualCodes[row.key]?.trim().toLowerCase();
                          if (!code) return;
                          const chosen = roster.filter(
                            (worker) => worker.code.trim().toLowerCase() === code,
                          );
                          setMatches({
                            ...matches,
                            [row.key]: chosen.length === 1 ? chosen[0]!.id : "",
                          });
                          if (chosen.length !== 1)
                            setMessage(`${row.key}: enter a unique employee code from this site.`);
                        }}
                      />
                    </label>
                    {link?.suggestions.length ? (
                      <p className="text-sm text-muted-foreground">
                        Suggested: {link.suggestions.map((worker) => worker.name).join(", ")}
                      </p>
                    ) : null}
                    {(problem || serverIssues[row.key]) && (
                      <p className="break-words text-sm text-destructive sm:col-span-2">
                        {problem || serverIssues[row.key]}
                      </p>
                    )}
                    {mode === "historical" && row.issues.length > 0 && (
                      <p className="break-words text-sm text-muted-foreground sm:col-span-2">
                        Workbook review notes · {row.issues.join(" ")}
                      </p>
                    )}
                    {createEmployee &&
                      (mode === "historical" || canImportStructures) &&
                      !link.matched &&
                      !link.suggestions.length && (
                        <div className="sm:col-span-2">
                          <Button
                            type="button"
                            variant="outline"
                            disabled={busy}
                            onClick={() => {
                              setCreationError("");
                              setCreating(creating === row.key ? null : row.key);
                              setEditing(null);
                              setReviewed(false);
                            }}
                          >
                            {creating === row.key
                              ? "Close employee details"
                              : "Create employee profile"}
                          </Button>
                          {creating === row.key && (
                            <fieldset
                              disabled={busy}
                              className="mt-2 grid gap-2 rounded-lg border p-3 sm:grid-cols-2"
                            >
                              <legend className="px-1 text-sm font-medium">
                                Review the new employee
                              </legend>
                              <p className="text-sm text-muted-foreground sm:col-span-2">
                                Save the profile to this site now. Salary is saved when you confirm
                                the import.
                              </p>
                              {(
                                [
                                  ["name", "Full name", row.name, 120],
                                  ["code", "Unique employee code", row.code, 30],
                                  ["staffType", "Staff Type (optional)", "", 80],
                                  [
                                    "designation",
                                    "Designation (optional)",
                                    row.designation ?? "",
                                    80,
                                  ],
                                ] as const
                              ).map(([field, label, value, length]) => (
                                <label className="grid gap-1 text-sm" key={field}>
                                  {label}
                                  <input
                                    className={inputClass}
                                    name={`${row.key}:new:${field}`}
                                    defaultValue={String(value)}
                                    maxLength={length}
                                  />
                                </label>
                              ))}
                              <label className="grid gap-1 text-sm">
                                Employment type
                                <select
                                  className={inputClass}
                                  aria-label="Employment type"
                                  name={`${row.key}:new:type`}
                                  defaultValue=""
                                >
                                  <option value="">Choose an employment type</option>
                                  <option value="permanent">Permanent</option>
                                  <option value="contract">Contractual</option>
                                  <option value="daily">Daily Worker</option>
                                  <option value="temporary">Temporary</option>
                                </select>
                              </label>
                              {creationError && (
                                <p role="alert" className="text-sm text-destructive sm:col-span-2">
                                  {creationError}
                                </p>
                              )}
                              <Button
                                type="button"
                                className="justify-self-start"
                                disabled={busy}
                                onClick={(event) => {
                                  if (event.currentTarget.form)
                                    void saveEmployee(row, new FormData(event.currentTarget.form));
                                }}
                              >
                                Save employee profile
                              </Button>
                            </fieldset>
                          )}
                        </div>
                      )}
                    {mode === "structures" && (
                      <div className="sm:col-span-2">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => {
                            setCreating(null);
                            setEditing(editing === row.key ? null : row.key);
                          }}
                        >
                          {editing === row.key ? "Close salary fields" : "Edit salary fields"}
                        </Button>
                        {editing === row.key && (
                          <fieldset
                            disabled={busy}
                            className="mt-2 grid gap-2 rounded-lg border p-3 sm:grid-cols-2"
                          >
                            <legend className="px-1 text-sm font-medium">Correct this row</legend>
                            {Object.entries(structureFields(row)).map(([header, value]) => {
                              const options =
                                header === "Category"
                                  ? PAYROLL_CATEGORIES
                                  : header === "Method"
                                    ? PAYROLL_METHODS
                                    : header === "Custom basis"
                                      ? ["monthly", "hourly", "daily"]
                                      : null;
                              return (
                                <label className="grid gap-1 text-sm" key={header}>
                                  {header}
                                  {options ? (
                                    <select
                                      className={inputClass}
                                      name={`${row.key}:${header}`}
                                      defaultValue={value}
                                    >
                                      <option value="">Choose an option</option>
                                      {options.map((item) => (
                                        <option key={item} value={item}>
                                          {item}
                                        </option>
                                      ))}
                                    </select>
                                  ) : (
                                    <input
                                      className={inputClass}
                                      name={`${row.key}:${header}`}
                                      defaultValue={value}
                                      type={header === "Effective Date" ? "date" : "text"}
                                    />
                                  )}
                                </label>
                              );
                            })}
                            <Button
                              type="button"
                              className="justify-self-start"
                              onClick={(event) => {
                                if (event.currentTarget.form)
                                  fixStructure(row, new FormData(event.currentTarget.form));
                              }}
                            >
                              Save row corrections
                            </Button>
                          </fieldset>
                        )}
                      </div>
                    )}
                    {mode === "historical" &&
                      (["gross", "net"] as const).map((key) => (
                        <label key={key} className="grid gap-1 text-sm">
                          {key === "gross" ? "Gross (BDT)" : "Net payable (BDT)"}
                          <input
                            className={inputClass}
                            value={money(row, key)}
                            disabled={busy}
                            onChange={(event) => {
                              setEdits({
                                ...edits,
                                [row.key]: { ...edits[row.key], [key]: event.target.value },
                              });
                              setReviewed(false);
                            }}
                          />
                        </label>
                      ))}
                  </>
                )}
              </div>
            );
          })}
          {lastPage > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={pageIndex === 0 || busy || !!editing || !!creating}
                onClick={() => setPage(pageIndex - 1)}
              >
                Previous
              </Button>
              <span className="text-sm">
                Page {pageIndex + 1} of {lastPage + 1}
              </span>
              <Button
                type="button"
                variant="outline"
                disabled={pageIndex === lastPage || busy || !!editing || !!creating}
                onClick={() => setPage(pageIndex + 1)}
              >
                Next
              </Button>
            </div>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={reviewed}
              onChange={(event) => setReviewed(event.target.checked)}
            />
            I reviewed employee matches, figures and cached values.
          </label>
          {busy && (
            <p role="status" className="text-sm">
              Saving the import changes…
            </p>
          )}
          {blockers.length > 0 && (
            <p
              id="salary-import-blockers"
              className="text-sm text-muted-foreground"
              aria-live="polite"
            >
              {blockers.join(" ")}
            </p>
          )}
          <Button
            disabled={busy || blockers.length > 0}
            aria-describedby={blockers.length ? "salary-import-blockers" : undefined}
            type="submit"
          >
            {busy ? "Importing…" : `Confirm import (${ready.length})`}
          </Button>
        </form>
      )}
      {outcome && (
        <div className="mt-3">
          <ImportCounts
            items={[
              ["Imported", outcome.saved],
              ["Skipped", outcome.skipped],
              ["Failed", outcome.failed],
            ]}
          />
        </div>
      )}
      {completedSkips.length > 0 && (
        <Button
          type="button"
          variant="outline"
          className="mt-2"
          onClick={() => downloadSkippedImport(completedSkips, "salary")}
        >
          Download skipped rows
        </Button>
      )}
      {completedSkips.length > 0 && (
        <p className="mt-2 text-sm text-muted-foreground">
          To retry, upload a workbook with only the corrected skipped rows.
        </p>
      )}
    </details>
  );
}
