import { Button } from "@/components/ui/button";
import type { ImportFilter } from "@/lib/import-review";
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
  counts: { matched: number; unmatched: number; invalid: number; ready: number };
  filter: ImportFilter;
  onFilter: (value: ImportFilter) => void;
  validOnly: boolean;
  onValidOnly: (value: boolean) => void;
  onExclude: (filter: "errors" | "unmatched") => void;
  onInclude: () => void;
  disabled: boolean;
}) {
  return (
    <section aria-label="Import review" className="grid min-w-0 gap-3">
      <dl className="grid grid-cols-2 gap-2 rounded-md border p-3 sm:grid-cols-4">
        {(
          [
            ["Matched", counts.matched],
            ["Unmatched", counts.unmatched],
            ["Invalid", counts.invalid],
            ["Ready to import", counts.ready],
          ] as const
        ).map(([label, count]) => (
          <div key={label}>
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{count}</dd>
          </div>
        ))}
      </dl>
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
