import { ImportCounts } from "@/components/ui/import-file";
import { Button } from "@/components/ui/button";
import type { ImportFilter, ImportSelectionAction, importSelection } from "@/lib/import-review";
import { inputClass } from "./ui";

export function ImportReviewControls({
  counts,
  filter,
  onFilter,
  validOnly,
  onValidOnly,
  onExclude,
  onInclude,
  disabled,
}: {
  counts: {
    total: number;
    matched: number;
    unmatched: number;
    invalid: number;
    ready: number;
    duplicates: number;
    skipped: number;
  };
  filter: ImportFilter;
  onFilter: (value: ImportFilter) => void;
  validOnly: boolean;
  onValidOnly: (value: boolean) => void;
  onExclude: (filter: "errors" | "unmatched") => void;
  onInclude: () => void;
  disabled: boolean;
}) {
  const statusAction = (status: ImportFilter) => ({
    active: filter === status,
    onClick: () => onFilter(status),
  });
  return (
    <section aria-label="Import review" className="grid min-w-0 gap-3">
      <ImportCounts
        items={[
          ["Total", counts.total, statusAction("all")],
          ["Valid", counts.ready, statusAction("valid")],
          ["Invalid", counts.invalid, statusAction("errors")],
          ["Duplicates", counts.duplicates, statusAction("duplicates")],
          ["Unmatched", counts.unmatched, statusAction("unmatched")],
          ["Skipped", counts.skipped],
        ]}
      />
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={validOnly}
          disabled={disabled}
          onChange={(event) => onValidOnly(event.target.checked)}
        />
        Import valid rows only
      </label>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm">
          Show rows
          <select
            className={inputClass}
            value={filter}
            disabled={disabled}
            onChange={(event) => onFilter(event.target.value as ImportFilter)}
          >
            <option value="all">All</option>
            <option value="matched">Matched</option>
            <option value="unmatched">Unmatched</option>
            <option value="errors">Errors</option>
            <option value="valid">Valid</option>
            <option value="duplicates">Duplicates</option>
            <option value="included">Included</option>
            <option value="excluded">Excluded</option>
          </select>
        </label>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !counts.unmatched}
          onClick={() => onExclude("unmatched")}
        >
          Exclude unmatched
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !counts.invalid}
          onClick={() => onExclude("errors")}
        >
          Exclude errors
        </Button>
        <Button type="button" variant="ghost" disabled={disabled} onClick={onInclude}>
          Include all again
        </Button>
      </div>
    </section>
  );
}

export function ImportIssues({ issues }: { issues: readonly string[] }) {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    if (issue) counts.set(issue, (counts.get(issue) ?? 0) + 1);
  }
  if (!counts.size) return null;
  const reasons = [...counts].sort((a, b) => b[1] - a[1]);
  return (
    <details className="min-w-0 rounded-lg border border-warning/25 bg-warning/5 p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        Review {reasons.length} {reasons.length === 1 ? "type of issue" : "types of issues"}
      </summary>
      <ul className="mt-2 grid gap-1.5">
        {reasons.map(([reason, count]) => (
          <li key={reason} className="flex min-w-0 items-start justify-between gap-2">
            <span className="min-w-0 break-words">{reason}</span>
            <span className="shrink-0 text-xs font-medium tabular-nums text-muted-foreground">
              {count} {count === 1 ? "row" : "rows"}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function ImportBulkSelection({
  counts,
  onAction,
  disabled,
}: {
  counts: ReturnType<typeof importSelection>;
  onAction: (action: ImportSelectionAction) => void;
  disabled: boolean;
}) {
  const actions: [ImportSelectionAction, string, boolean][] = [
    ["include", "Select all matching rows", counts.includedMatching === counts.matching],
    ["exclude", "Deselect all matching rows", !counts.includedMatching],
    ["valid", "Select valid rows only", !counts.total],
    ["none", "Deselect all records", !counts.selected],
    ["duplicates", "Exclude all duplicate records", !counts.selectedDuplicates],
  ];
  return (
    <div className="grid gap-2 text-sm">
      <p className="text-muted-foreground" aria-live="polite">
        {counts.total.toLocaleString()} total · {counts.selected.toLocaleString()} selected ·{" "}
        {counts.validSelected.toLocaleString()} valid selected · {counts.excluded.toLocaleString()}{" "}
        excluded
        {counts.outside > 0 && (
          <strong className="block font-medium text-foreground">
            {counts.outside.toLocaleString()} selected outside the current filters.
          </strong>
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        {actions.map(([action, label, unavailable]) => (
          <Button
            key={action}
            type="button"
            size="sm"
            variant="outline"
            className="min-h-10 max-w-full whitespace-normal"
            disabled={disabled || unavailable}
            onClick={() => onAction(action)}
          >
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
}
