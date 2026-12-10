import { toCsv } from "./employee-import";
import { downloadBlob } from "./site-office";

export type ImportFilter = "all" | "matched" | "unmatched" | "errors";

export function matchesImportFilter(
  filter: ImportFilter,
  row: { matched: boolean; invalid: boolean },
) {
  switch (filter) {
    case "matched":
      return row.matched;
    case "unmatched":
      return !row.matched;
    case "errors":
      return row.invalid;
    default:
      return true;
  }
}

export type SkippedImportRow = {
  row: number | string;
  code: string;
  name: string;
  reason: string;
};

export function skippedImportCsv(rows: readonly SkippedImportRow[]) {
  const cell = (value: string | number) =>
    typeof value === "string" && /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(value) ? "'" + value : value;
  return toCsv([
    ["Workbook row", "Employee code", "Employee name", "Reason"],
    ...rows.map(({ row, code, name, reason }) => [row, code, name, reason].map(cell)),
  ]);
}

export function downloadSkippedImport(rows: readonly SkippedImportRow[], name: string) {
  downloadBlob(
    new Blob([skippedImportCsv(rows)], { type: "text/csv;charset=utf-8" }),
    `simex-${name}-skipped.csv`,
  );
}
