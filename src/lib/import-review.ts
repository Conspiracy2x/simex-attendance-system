import { toCsv } from "./employee-import";
import { downloadBlob } from "./site-office";

export type ImportFilter =
  "all" | "matched" | "unmatched" | "errors" | "valid" | "duplicates" | "included" | "excluded";

export function matchesImportFilter(
  filter: ImportFilter,
  row: {
    matched: boolean;
    invalid: boolean;
    valid?: boolean;
    duplicate?: boolean;
    excluded?: boolean;
  },
) {
  switch (filter) {
    case "valid":
      return !!row.valid;
    case "duplicates":
      return !!row.duplicate;
    case "included":
      return !row.excluded;
    case "excluded":
      return !!row.excluded;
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

export type ImportSelectionAction = "include" | "exclude" | "valid" | "none" | "duplicates";

export type SelectableImportRow<Key> = {
  key: Key;
  valid: boolean;
  duplicate: boolean;
};

export function importSelection<Key>(
  rows: readonly SelectableImportRow<Key>[],
  matching: ReadonlySet<Key>,
  excluded: ReadonlySet<Key>,
) {
  const selected = rows.filter((row) => !excluded.has(row.key));
  return {
    total: rows.length,
    selected: selected.length,
    validSelected: selected.filter((row) => row.valid).length,
    excluded: rows.length - selected.length,
    outside: selected.filter((row) => !matching.has(row.key)).length,
    matching: matching.size,
    includedMatching: selected.filter((row) => matching.has(row.key)).length,
    selectedDuplicates: selected.some((row) => row.duplicate),
  };
}

export function updateImportSelection<Key>(
  rows: readonly SelectableImportRow<Key>[],
  matching: ReadonlySet<Key>,
  excluded: ReadonlySet<Key>,
  action: ImportSelectionAction,
): Set<Key> {
  return new Set(
    rows
      .filter((row) => {
        switch (action) {
          case "include":
            return excluded.has(row.key) && !matching.has(row.key);
          case "exclude":
            return excluded.has(row.key) || matching.has(row.key);
          case "valid":
            return !row.valid;
          case "none":
            return true;
          case "duplicates":
            return excluded.has(row.key) || row.duplicate;
        }
      })
      .map(({ key }) => key),
  );
}

export function duplicateImportKeys<Key>(keys: Iterable<Key>) {
  const seen = new Set<Key>();
  const duplicates = new Set<Key>();
  for (const key of keys) {
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  return duplicates;
}
