import { historyKey } from "./historical-workbook";

export type HistoryStatus = "all" | "valid" | "invalid" | "review" | "duplicates" | "unmatched";
export type HistoryInclusion = "all" | "included" | "excluded";
export const HISTORY_STATUS_LABELS: Record<HistoryStatus, string> = {
  all: "All records",
  valid: "Valid records",
  invalid: "Invalid records",
  review: "Needs review",
  duplicates: "Duplicates",
  unmatched: "Unmatched employees",
};

export const EMPTY_HISTORY_FILTERS = {
  status: "all" as HistoryStatus,
  inclusion: "all" as HistoryInclusion,
  shift: "",
  date: "",
  staffType: "",
};

export type HistoryFilterRow = {
  key: string;
  text: string;
  valid: boolean;
  duplicate: boolean;
  needsReview: boolean;
  unmatched: boolean;
  shift: string | null;
  date: string;
  staffType: string;
};

export function filterHistoryRows<Row extends HistoryFilterRow>(
  rows: readonly Row[],
  filters: typeof EMPTY_HISTORY_FILTERS,
  search: string,
  excluded: ReadonlySet<string>,
) {
  const query = historyKey(search);
  return rows.filter((row) => {
    const included = !excluded.has(row.key);
    const status = filters.status;
    return (
      (status === "all" ||
        (status === "valid" && row.valid) ||
        (status === "invalid" && !row.valid && !row.needsReview) ||
        (status === "review" && row.needsReview) ||
        (status === "duplicates" && row.duplicate) ||
        (status === "unmatched" && row.unmatched)) &&
      (filters.inclusion === "all" || (filters.inclusion === "included") === included) &&
      (!filters.shift || filters.shift === (row.shift ?? "unassigned")) &&
      (!filters.date || filters.date === (row.date || "missing")) &&
      (!filters.staffType || filters.staffType === (historyKey(row.staffType) || "missing")) &&
      historyKey(row.text).includes(query)
    );
  });
}

export function isSavedAttendanceDuplicate(issue: string) {
  return /^(historical attendance|live attendance or a correction) already exists on this date\.?$/i.test(
    issue.trim(),
  );
}

export const REVIEWABLE_HOURS =
  /checkout is on the following day|working time exceeds the maximum|supplied hours exceed this shift policy|breakdown differs|overtime exceeds the time eligible/i;
