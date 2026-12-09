import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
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
import { formatMoney, parseMoney } from "@/lib/payroll/money";
import {
  downloadPayrollTemplate,
  previewSylhetWorkbook,
  readPayrollWorkbook,
} from "@/lib/payroll/workbook";
import { inputClass } from "./ui";

type Candidate = {
  key: string;
  name: string;
  code: string;
  issues: string[];
  payload: Record<string, Json>;
};
type Mode = "structures" | "historical";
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

export function PayrollImport({
  employees,
  submit,
}: {
  employees: EmployeeMatch[];
  submit: (operation: string, payload: Record<string, Json>) => Promise<void>;
}) {
  const [mode, setMode] = useState<Mode>("structures");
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
  const [message, setMessage] = useState("");
  const current = useMemo(() => rows.filter((row) => !excluded[row.key]), [rows, excluded]);
  const linked = useMemo(
    () =>
      matchPayrollImport(
        current.map(({ key, name, code }) => ({
          name,
          code,
          ...(matches[key] ? { confirmation: matches[key] } : {}),
        })),
        employees,
      ),
    [current, matches, employees],
  );

  async function load(file: File) {
    setBusy(true);
    setRows([]);
    setMatches({});
    setManualCodes({});
    setEdits({});
    setExcluded({});
    setReviewed(false);
    setPage(0);
    setMessage("");
    try {
      const contents = await file.arrayBuffer();
      const sheets = readPayrollWorkbook(new Uint8Array(contents));
      const candidates: Candidate[] = [];
      const first = sheets.values().next().value;
      const overrides = custom
        ? Object.fromEntries(
            Object.entries(mapping)
              .filter(([, column]) => column.trim())
              .map(([key, column]) => [key, excelColumn(column)]),
          )
        : {};
      if (mode === "structures" && first) {
        for (const row of readSalaryStructures(first, overrides)) {
          candidates.push({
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
              monthlyMinutes: row.monthlyMinutes,
              salaryDays: row.salaryDays,
              standardDailyMinutes: row.standardDailyMinutes,
              hourlyRate: encode(row.hourlyRate),
              dailyRate: encode(row.dailyRate),
              overtimeRate: encode(row.overtimeRate),
              allowances: Object.entries({
                Food: row.food,
                Mobile: row.mobile,
                Other: row.other,
              }).flatMap(([id, value]) =>
                value === null ? [] : [{ id, basis: "monthly", amount: value.toString() }],
              ),
              sourceLine: row.line,
            },
          });
        }
      } else if (first) {
        const reference = custom
          ? []
          : previewSylhetWorkbook(sheets).filter((sheet) => sheet.available);
        const layout: HistoricalColumns = { ...STANDARD_HISTORICAL_COLUMNS };
        if (custom) {
          const row = Number(firstDataRow);
          if (!Number.isInteger(row) || row < 1 || row > 20000)
            throw new Error("Enter a valid first data row.");
          for (const key of ["name", "totalHours", "basic", "gross", "net"]) {
            if (!(key in overrides))
              throw new Error("Map Name, Total hours, Basic earnings, Gross and Net payable.");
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
                sheet: "Salary History",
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
      setRows(candidates);
      if (!candidates.length)
        setMessage("No salary rows were detected. Check the template or selected import type.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to read the salary workbook.");
    } finally {
      setBusy(false);
    }
  }

  const unresolved = linked.filter((link) => !link.matched || link.duplicate).length;
  function confirm() {
    return async (data: FormData) => {
      setBusy(true);
      setMessage("");
      try {
        if (!reviewed || unresolved || !current.length || current.length > 2000)
          throw new Error("Review matches and select between 1 and 2,000 rows.");
        const batch = current.map((row, index) => {
          const match = linked[index]?.matched;
          if (!match) throw new Error("Confirm each employee match.");
          if (mode === "structures" && row.issues.length)
            throw new Error(
              `${row.key} has invalid settings. Correct the workbook or exclude the row.`,
            );
          const values = { ...row.payload };
          if (mode === "historical") {
            for (const key of ["gross", "net"] as const) {
              if (edits[row.key]?.[key] !== undefined)
                values[key] = parseMoney(edits[row.key]![key]!).toString();
              if (values[key] === null)
                throw new Error(`${row.key} needs a reviewed ${key} amount.`);
            }
            values["reviewFlags"] = row.issues;
          }
          return { ...values, employeeId: match.id, matchConfirmed: !!matches[row.key] };
        });
        const month = String(data.get("month") ?? "");
        await submit("import", {
          mode,
          fingerprint,
          reviewed: true,
          month: month ? `${month}-01` : null,
          rows: batch,
        });
        setRows([]);
        setReviewed(false);
        setMessage(`Imported ${batch.length} salary records.`);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Unable to import payroll.");
      } finally {
        setBusy(false);
      }
    };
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
      <summary className="cursor-pointer font-medium">Import Excel workbook</summary>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <Button variant="outline" onClick={() => void downloadTemplate("structures")}>
          Salary structure template
        </Button>
        <Button variant="outline" onClick={() => void downloadTemplate("historical")}>
          Salary history template
        </Button>
        <label className="grid gap-1 text-sm">
          Import type
          <select
            className={inputClass}
            value={mode}
            disabled={busy}
            onChange={(event) => {
              setMode(event.target.value as Mode);
              setRows([]);
              setMessage("");
            }}
          >
            <option value="structures">Salary structures</option>
            <option value="historical">Historical salary</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Workbook
          <input
            className={inputClass}
            type="file"
            accept=".xlsx"
            disabled={busy}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void load(file);
            }}
          />
        </label>
      </div>
      {rows.length === 0 && (
        <details className="mt-3 rounded border p-2">
          <summary className="cursor-pointer text-sm">Custom worksheet columns</summary>
          <label className="mt-2 flex gap-2 text-sm">
            <input
              type="checkbox"
              checked={custom}
              onChange={(event) => setCustom(event.target.checked)}
            />{" "}
            Map columns on the first worksheet before uploading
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
        </details>
      )}
      {message && (
        <p role="status" className="mt-3 text-sm">
          {message}
        </p>
      )}
      {rows.length > 0 && (
        <form
          className="mt-3 grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void confirm()(new FormData(event.currentTarget));
          }}
        >
          <p className="text-sm">
            {current.length} rows selected · {unresolved} unresolved or duplicate matches
          </p>
          {rows.slice(page * 15, page * 15 + 15).map((row) => {
            const link = linked[current.indexOf(row)];
            return (
              <div className="grid gap-2 rounded-lg border p-2 sm:grid-cols-2" key={row.key}>
                <span className="text-sm font-medium">
                  {row.name || row.code} · {row.key}
                </span>
                <label className="text-sm">
                  <input
                    type="checkbox"
                    checked={!excluded[row.key]}
                    onChange={(event) =>
                      setExcluded({ ...excluded, [row.key]: !event.target.checked })
                    }
                  />{" "}
                  Include row
                </label>
                {!excluded[row.key] && (
                  <>
                    <label className="grid gap-1 text-sm">
                      Employee match
                      <select
                        className={inputClass}
                        value={matches[row.key] ?? link?.matched?.id ?? ""}
                        onChange={(event) =>
                          setMatches({ ...matches, [row.key]: event.target.value })
                        }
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
                        onChange={(event) => {
                          setManualCodes({ ...manualCodes, [row.key]: event.target.value });
                          setReviewed(false);
                        }}
                        onBlur={() => {
                          const code = manualCodes[row.key]?.trim().toLowerCase();
                          if (!code) return;
                          const chosen = employees.filter(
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
                    {row.issues.map((issue) => (
                      <p className="text-sm text-destructive" key={issue}>
                        {issue}
                      </p>
                    ))}
                    {mode === "historical" &&
                      (["gross", "net"] as const).map((key) => (
                        <label key={key} className="grid gap-1 text-sm">
                          {key === "gross" ? "Gross (BDT)" : "Net payable (BDT)"}
                          <input
                            className={inputClass}
                            value={money(row, key)}
                            onChange={(event) =>
                              setEdits({
                                ...edits,
                                [row.key]: { ...edits[row.key], [key]: event.target.value },
                              })
                            }
                          />
                        </label>
                      ))}
                  </>
                )}
              </div>
            );
          })}
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              Previous
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={(page + 1) * 15 >= rows.length}
              onClick={() => setPage(page + 1)}
            >
              Next
            </Button>
          </div>
          {mode === "historical" && (
            <label className="grid gap-1 text-sm">
              Historical month
              <input name="month" type="month" required className={inputClass} />
            </label>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={reviewed}
              onChange={(event) => setReviewed(event.target.checked)}
            />
            I reviewed employee matches, figures and cached values.
          </label>
          <Button disabled={busy || !reviewed || !!unresolved || !current.length} type="submit">
            Confirm import
          </Button>
        </form>
      )}
    </details>
  );
}
