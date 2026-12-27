import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  requestSalaryEligibility,
  usePayrollScope,
  type SalaryEligibility,
} from "@/lib/payroll/api";
import { SALARY_ELIGIBILITY_START } from "@/lib/payroll/calculation";
import { rupees } from "@/lib/payroll/form-values";
import { payrollMoney } from "@/lib/payroll/presentation";
import { inputClass } from "./ui";

export function EligibilityEditor({
  site,
  employees,
  today,
  bulk = false,
}: {
  site: string;
  employees: { id: string; full_name: string; employee_code: string }[];
  today: string;
  bulk?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [effectiveFrom, setEffectiveFrom] = useState(
    today < SALARY_ELIGIBILITY_START ? SALARY_ELIGIBILITY_START : today,
  );
  const [choice, setChoice] = useState("");
  const [selection, setSelection] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const cache = useQueryClient();
  const selectedIds = useMemo(() => new Set(selection), [selection]);
  const employeeIds = bulk ? selection : employees.map(({ id }) => id);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        setConfirmed(false);
        setMessage("");
        setSelection([]);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" disabled={!employees.length}>
          {bulk ? "Update overtime eligibility in bulk" : "Change overtime eligibility"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle>Overtime eligibility</DialogTitle>
        <DialogDescription>
          Yes uses hourly pay. No uses fixed monthly pay. Current salary amounts stay in place.
        </DialogDescription>
        <form
          className="grid gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!confirmed) {
              setConfirmed(true);
              return;
            }
            setBusy(true);
            setMessage("");
            try {
              await requestSalaryEligibility(site, "save", {
                employeeIds,
                effectiveFrom,
                eligible: choice === "yes",
              });
              await cache.invalidateQueries({ queryKey: ["payroll"] });
              setOpen(false);
            } catch (error) {
              setMessage(error instanceof Error ? error.message : "Could not save eligibility.");
            } finally {
              setBusy(false);
            }
          }}
        >
          <fieldset className="grid gap-2" disabled={confirmed || busy}>
            <label className="grid gap-1 text-sm">
              Overtime eligible
              <select
                className={inputClass}
                required
                value={choice}
                onChange={(event) => setChoice(event.target.value)}
              >
                <option value="">Choose a setting</option>
                <option value="yes">Yes · hourly salary</option>
                <option value="no">No · fixed monthly salary</option>
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              Effective date
              <input
                className={inputClass}
                type="date"
                min={SALARY_ELIGIBILITY_START}
                required
                value={effectiveFrom}
                onChange={(event) => setEffectiveFrom(event.target.value)}
              />
            </label>
            {bulk && (
              <>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={selection.length === employees.length}
                    onChange={(event) =>
                      setSelection(event.target.checked ? employees.map(({ id }) => id) : [])
                    }
                  />
                  Select all {employees.length} matching employees
                </label>
                <div className="grid max-h-48 gap-1 overflow-y-auto rounded border p-2">
                  {employees.map((employee) => (
                    <label key={employee.id} className="flex items-center gap-2 py-1 text-sm">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(employee.id)}
                        onChange={(event) =>
                          setSelection((current) =>
                            event.target.checked
                              ? [...current, employee.id]
                              : current.filter((id) => id !== employee.id),
                          )
                        }
                      />
                      {employee.employee_code} · {employee.full_name}
                    </label>
                  ))}
                </div>
              </>
            )}
          </fieldset>
          {confirmed && (
            <p role="status" className="text-sm">
              Set {employeeIds.length} {employeeIds.length === 1 ? "employee" : "employees"} to{" "}
              {choice === "yes" ? "hourly" : "fixed monthly"} pay from {effectiveFrom}.
            </p>
          )}
          {message && (
            <p role="alert" className="text-sm text-destructive">
              {message}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || !choice || !employeeIds.length}>
              {busy ? "Saving…" : confirmed ? "Confirm eligibility" : "Review change"}
            </Button>
            {confirmed && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setConfirmed(false)}
              >
                Back
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EligibilityHistory({
  versions,
  today,
}: {
  versions: SalaryEligibility[];
  today: string;
}) {
  const current = versions.find(({ effectiveFrom }) => effectiveFrom <= today);
  return (
    <div className="grid gap-1 text-sm">
      <p>
        <strong>Overtime eligible:</strong>{" "}
        {current
          ? current.eligible
            ? "Yes · hourly salary"
            : "No · fixed monthly salary"
          : "Needs configuration"}
      </p>
      {current && <p className="text-muted-foreground">Effective {current.effectiveFrom}</p>}
      {!!versions.length && (
        <details>
          <summary className="cursor-pointer">Eligibility history</summary>
          <ul className="ml-4 list-disc">
            {versions.map((version) => (
              <li key={version.effectiveFrom}>
                {version.effectiveFrom} ·{" "}
                {version.eligible ? "Hourly salary" : "Fixed monthly salary"}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

type AbsenceRow = {
  date: string;
  decision: null | { status: "deduct" | "waive"; amount: string; reason: string };
};

export function FixedAbsenceReview({
  site,
  employee,
  month,
  canReview,
}: {
  site: string;
  employee: string;
  month: string;
  canReview: boolean;
}) {
  const cache = useQueryClient();
  const scope = usePayrollScope();
  const { data, error } = useQuery({
    queryKey: [...scope, "fixedAbsences", month, employee],
    queryFn: () =>
      requestSalaryEligibility<AbsenceRow[]>(site, "absences", { employeeId: employee, month }),
    enabled: month >= "2026-12-01",
    gcTime: 0,
    retry: false,
  });
  const [dates, setDates] = useState<string[]>([]);
  const [decision, setDecision] = useState("waive");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  if (error)
    return (
      <p role="alert" className="text-sm text-destructive">
        {error.message}
      </p>
    );
  if (!data?.length) return null;
  return (
    <details
      className="rounded-lg border p-3 text-sm"
      open={data.some((row) => !row.decision) || undefined}
    >
      <summary className="cursor-pointer font-medium">
        Unauthorized absences · {data.length} dates, {data.filter((row) => !row.decision).length} to
        review
      </summary>
      <form
        className="mt-2 grid gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          setBusy(true);
          setMessage("");
          try {
            await requestSalaryEligibility(site, "review_absences", {
              employeeId: employee,
              month,
              dates,
              decision,
              reason: String(fields.get("reason") ?? ""),
              amount: decision === "deduct" ? rupees(String(fields.get("amount") ?? "")) : "0",
            });
            setDates([]);
            setMessage("Decision saved. Recalculate the draft to see the updated payable salary.");
            await cache.invalidateQueries({ queryKey: ["payroll"] });
          } catch (error) {
            setMessage(error instanceof Error ? error.message : "Could not review the absences.");
          } finally {
            setBusy(false);
          }
        }}
      >
        <ul className="divide-y">
          {data.map((row) => (
            <li key={row.date} className="py-2">
              <label className="flex gap-2">
                {canReview && (
                  <input
                    type="checkbox"
                    checked={dates.includes(row.date)}
                    onChange={(event) =>
                      setDates((old) =>
                        event.target.checked
                          ? [...old, row.date]
                          : old.filter((day) => day !== row.date),
                      )
                    }
                  />
                )}
                <span>
                  {row.date} ·{" "}
                  {row.decision?.status === "deduct"
                    ? payrollMoney(row.decision.amount)
                    : row.decision?.status === "waive"
                      ? "Waived"
                      : "Pending"}
                  {row.decision && (
                    <span className="block text-muted-foreground">{row.decision.reason}</span>
                  )}
                </span>
              </label>
            </li>
          ))}
        </ul>
        {canReview && (
          <>
            <label className="grid gap-1">
              Decision
              <select
                className={inputClass}
                value={decision}
                onChange={(event) => setDecision(event.target.value)}
              >
                <option value="waive">Waive deduction</option>
                <option value="deduct">Deduct a custom amount</option>
                <option value="pending">Return to pending</option>
              </select>
            </label>
            {decision === "deduct" && (
              <label className="grid gap-1">
                Deduction per selected date (BDT)
                <input
                  className={inputClass}
                  name="amount"
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                />
              </label>
            )}
            <label className="grid gap-1">
              Review reason
              <textarea className={inputClass} name="reason" maxLength={500} required />
            </label>
            <Button className="w-fit" type="submit" disabled={busy || !dates.length}>
              Save decision for {dates.length} selected
            </Button>
          </>
        )}
        {message && <p role="status">{message}</p>}
      </form>
    </details>
  );
}
