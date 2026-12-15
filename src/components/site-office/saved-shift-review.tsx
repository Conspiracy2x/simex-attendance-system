import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { withPayroll } from "@/integrations/supabase/payroll-database";
import { formatClock } from "@/lib/attendance-rules";
import { usePayrollScope } from "@/lib/payroll/api";
import { hoursAndMinutes } from "@/lib/payroll/presentation";
import { soKeys } from "@/lib/site-office";
import { inputClass } from "./ui";

type SavedRow = {
  id: string;
  code: string;
  name: string;
  status: string;
  regular: number;
  additional: number;
  overtime: number;
  remarks: string | null;
  punches: Partial<Record<"mi" | "mo" | "ai" | "fo" | "oi" | "oo", number | null>> | null;
  locked: boolean;
  shiftType?: "day" | "night" | null;
};

export function SavedShiftReview({
  site,
  month,
  today,
}: {
  site: string;
  month: string;
  today: string;
}) {
  const [day, setDay] = useState("");
  const [includeAssigned, setIncludeAssigned] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [shift, setShift] = useState<"" | "day" | "night">("");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const scope = usePayrollScope();
  const cache = useQueryClient();
  const validDate = day.slice(0, 7) === month && day < today;
  const rows = useQuery({
    queryKey: [...scope, "saved-shift-review", day],
    enabled: validDate,
    queryFn: async () => {
      const { data, error } = await withPayroll(supabase).rpc("review_saved_attendance_shifts", {
        p_site: site,
        p_day: day,
      });
      if (error) throw error;
      return data as unknown as SavedRow[];
    },
  });
  const visible = (rows.data ?? []).filter((row) => includeAssigned || !row.shiftType);
  const available = visible.filter((row) => !row.locked);
  const ready = available.filter((row) => selected.includes(row.id) && row.shiftType !== shift);
  async function save() {
    if (!shift || !ready.length || ready.length > 500 || reason.trim().length < 5 || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const { error } = await withPayroll(supabase).rpc("review_saved_attendance_shifts", {
        p_site: site,
        p_day: day,
        p_ids: ready.map(({ id }) => id),
        p_shift: shift,
        p_reason: reason.trim(),
      });
      if (error) {
        setMessage(error.message);
        return;
      }
      setMessage(
        `Updated ${ready.length} attendance records. Recalculate any affected draft payroll before approval.`,
      );
      setSelected([]);
      setShift("");
      setReason("");
      await Promise.all([
        cache.invalidateQueries({ queryKey: scope }),
        cache.invalidateQueries({ queryKey: soKeys.all }),
      ]);
    } catch {
      setMessage(
        "The request could not be confirmed. Reload the date to see which records remain.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="rounded-lg border bg-card p-3">
      <summary className="cursor-pointer font-semibold">Assign shifts to saved attendance</summary>
      <div className="mt-3 grid gap-3 text-sm">
        <p className="text-muted-foreground">
          Check the original workbook and saved times. Only the shift label changes. Recorded hours,
          punches and approvals are kept.
        </p>
        <label className="grid max-w-xs gap-1">
          Attendance date
          <input
            type="date"
            className={inputClass}
            min={`${month}-01`}
            value={day}
            disabled={busy}
            onChange={(event) => {
              setDay(event.target.value);
              setIncludeAssigned(false);
              setSelected([]);
              setShift("");
              setReason("");
              setMessage("");
            }}
          />
        </label>
        {day && !validDate && <p>Choose a completed date in the selected month.</p>}
        {validDate && rows.isPending && <p>Loading saved attendance…</p>}
        {rows.isError && (
          <p role="alert">
            Could not load saved attendance. Check permissions and confirm the database migration is
            installed.
          </p>
        )}
        {validDate && rows.isSuccess && (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={includeAssigned}
              disabled={busy}
              onChange={(event) => {
                setIncludeAssigned(event.target.checked);
                setSelected([]);
              }}
            />
            Include assigned shifts for correction
          </label>
        )}
        {validDate && rows.isSuccess && visible.length === 0 && (
          <p>No saved Excel records need a shift on this date.</p>
        )}
        {!!visible.length && (
          <>
            <Button
              variant="outline"
              className="w-fit"
              disabled={busy || !available.length}
              onClick={() =>
                setSelected(
                  selected.length === Math.min(500, available.length)
                    ? []
                    : available.slice(0, 500).map(({ id }) => id),
                )
              }
            >
              {selected.length === Math.min(500, available.length)
                ? "Clear selection"
                : `Select up to ${Math.min(500, available.length)} available`}
            </Button>
            <ul className="max-h-96 divide-y overflow-auto rounded border">
              {visible.map((row) => (
                <li key={row.id}>
                  <label className="flex items-start gap-3 p-2">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={selected.includes(row.id)}
                      disabled={
                        busy || row.locked || (selected.length >= 500 && !selected.includes(row.id))
                      }
                      onChange={(event) =>
                        setSelected((current) =>
                          event.target.checked
                            ? [...current, row.id]
                            : current.filter((id) => id !== row.id),
                        )
                      }
                    />
                    <span>
                      <strong>
                        {row.code} · {row.name} ·{" "}
                        {row.shiftType === "day"
                          ? "Day Shift"
                          : row.shiftType === "night"
                            ? "Night Shift"
                            : "Unassigned"}
                      </strong>
                      <span className="block text-muted-foreground">
                        {hoursAndMinutes(row.regular)} regular · {hoursAndMinutes(row.additional)}{" "}
                        additional · {hoursAndMinutes(row.overtime)} overtime
                        {row.locked ? " · Locked by payroll or live attendance" : ""}
                      </span>
                      {row.punches && (
                        <span className="block text-muted-foreground">
                          {(["mi", "mo", "ai", "fo", "oi", "oo"] as const)
                            .flatMap((key) => {
                              const time = row.punches?.[key];
                              return time == null ? [] : [formatClock(time)];
                            })
                            .join(" · ")}
                        </span>
                      )}
                      {row.remarks && (
                        <span className="block text-muted-foreground">{row.remarks}</span>
                      )}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="grid gap-1">
                Assign to selected records
                <select
                  className={inputClass}
                  value={shift}
                  disabled={busy}
                  onChange={(event) => setShift(event.target.value as typeof shift)}
                >
                  <option value="">Choose a shift</option>
                  <option value="day">Day Shift</option>
                  <option value="night">Night Shift</option>
                </select>
              </label>
              <label className="grid gap-1">
                Review reason
                <input
                  className={inputClass}
                  value={reason}
                  maxLength={500}
                  disabled={busy}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
            </div>
            <Button
              className="w-fit"
              disabled={busy || !shift || !ready.length || reason.trim().length < 5}
              onClick={() => void save()}
            >
              {busy ? "Saving…" : `Assign shift (${ready.length})`}
            </Button>
          </>
        )}
        {message && <p role="status">{message}</p>}
      </div>
    </details>
  );
}
