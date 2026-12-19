import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { withPayroll } from "@/integrations/supabase/payroll-database";
import {
  datesBetween,
  SHIFT_LABELS,
  formatShiftClock,
  formatDate,
  formatDuration,
  STATUS_TEXT,
} from "@/lib/attendance-rules";
import { loadMonthlyAttendance } from "@/lib/monthly-attendance";
import { recordedWorkMinutes, savedDayEarnings, type SalaryRecord } from "@/lib/monthly-workbooks";
import { registerTotals } from "@/lib/register-totals";
import { usePayrollScope } from "@/lib/payroll/api";
import { payrollMoney } from "@/lib/payroll/presentation";
import { monthRange, soKeys, type Site } from "@/lib/site-office";
import { useSiteOffice } from "./context";
import type { SalaryRegisterWorker } from "./salary-register";

const VIEWS = ["Attendance", "Salary", "Combined"] as const;
type View = (typeof VIEWS)[number];
type SavedDays = {
  employeeId: string;
  staffType: string | null;
  status: string | null;
  payrollHere?: boolean | null;
  net?: string | null;
  calculation: SalaryRecord["calculation"] | null;
};
export type RegisterColumn = {
  key: string;
  title: string;
  number?: boolean;
  cell: (worker: SalaryRegisterWorker) => ReactNode;
};
const hours = (minutes: number | null) => (minutes === null ? "" : formatDuration(minutes));

export function MonthlyRegister({
  site,
  month,
  workers,
  allWorkers,
  columns,
  onEmployee,
}: {
  site: Site;
  month: string;
  workers: SalaryRegisterWorker[];
  allWorkers: SalaryRegisterWorker[];
  columns: RegisterColumn[];
  onEmployee: (id: string) => void;
}) {
  const { now, access } = useSiteOffice();
  const scope = usePayrollScope();
  const [view, setView] = useState<View>("Combined");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [focused, setFocused] = useState<{ employeeId: string; index: number } | null>(null);
  const attendanceVisible = view !== "Salary";
  const salaryVisible = view !== "Attendance";
  const { from, to } = monthRange(month);
  const dates = useMemo(() => datesBetween(from, to), [from, to]);
  const ids = useMemo(() => [...new Set(allWorkers.map(({ id }) => id))].sort(), [allWorkers]);
  const attendance = useQuery({
    queryKey: [...soKeys.days(site.id, from, to), "monthly-register", access.userId, now.date],
    enabled: attendanceVisible,
    queryFn: () => loadMonthlyAttendance(site, month, now),
  });
  const snapshots = useQuery({
    queryKey: [...scope, "monthly-register-days", from, ids],
    queryFn: async () => {
      const rows: SavedDays[] = [];
      for (let i = 0; i < ids.length; i += 100) {
        const { data, error } = await withPayroll(supabase).rpc("payroll_monthly_register_days", {
          p_site: site.id,
          p_month: from,
          p_workers: ids.slice(i, i + 100),
        });
        if (error) throw error;
        rows.push(...(data as unknown as SavedDays[]));
      }
      return rows;
    },
    retry: false,
    gcTime: 0,
  });

  const allRows = useMemo(() => {
    const attendanceById = new Map(attendance.data?.map((person) => [person.id, person.days]));
    const savedById = new Map(snapshots.data?.map((entry) => [entry.employeeId, entry]));
    return allWorkers.map((worker) => {
      const saved = savedById.get(worker.id);
      const actual = new Map(attendanceById.get(worker.id)?.map((day) => [day.date, day]));
      const computed = new Map(saved?.calculation?.days?.map((day) => [day.date, day]));
      const cells = dates.map((date, index) => {
        const entry = actual.get(date);
        const snapshot = computed.get(date);
        const currentMinutes = recordedWorkMinutes(entry);
        const earnings = savedDayEarnings(
          saved?.status ?? null,
          saved?.calculation ?? null,
          snapshot,
          index,
        );
        const importedHours = saved?.calculation?.dailyHours?.[index];
        const importedMinutes =
          saved?.status === "historical" &&
          typeof importedHours === "number" &&
          Number.isFinite(importedHours) &&
          importedHours >= 0 &&
          importedHours <= 24
            ? Math.round(importedHours * 60)
            : null;
        const hasSnapshot =
          saved?.status === "historical"
            ? earnings !== null || importedMinutes !== null
            : !!snapshot && (earnings !== null || snapshot.actualMinutes != null);
        const savedBasis = view === "Combined" && hasSnapshot;
        const savedMinutes =
          importedMinutes ??
          (snapshot &&
          (snapshot.actualMinutes ||
            snapshot.attendanceSource ||
            snapshot.approvedLeaveUnits ||
            snapshot.holiday)
            ? (snapshot.actualMinutes ?? null)
            : null);
        const minutes = savedBasis ? savedMinutes : currentMinutes;
        const overtime = savedBasis
          ? savedMinutes === null
            ? null
            : (snapshot?.payableOvertimeMinutes ?? null)
          : currentMinutes === null
            ? null
            : (entry?.overtime ?? null);
        const state = savedBasis ? snapshot?.status : entry?.status;
        const status =
          !savedBasis && entry?.label
            ? entry.label
            : state
              ? (STATUS_TEXT[state as keyof typeof STATUS_TEXT] ?? state)
              : "";
        return {
          date,
          entry,
          minutes,
          overtime,
          earnings,
          status,
          snapshot,
          shiftType:
            (view === "Salary" || savedBasis ? snapshot?.shiftType : entry?.shiftType) ?? null,
          savedBasis,
          currentMinutes,
        };
      });
      const net = saved?.payrollHere === false ? null : (saved?.net ?? worker.net);
      const row = {
        worker,
        staffType: saved?.staffType,
        cells,
        net,
        payrollElsewhere: saved?.payrollHere === false,
        savedStatus: saved?.status,
      };
      const totals = registerTotals([row], dates.length);
      return { ...row, worked: totals.minutes, overtime: totals.overtime, earned: totals.earnings };
    });
  }, [allWorkers, attendance.data, snapshots.data, dates, view]);
  const matrix = useMemo(() => {
    const visible = new Set(workers.map(({ id }) => id));
    return allRows.filter(({ worker }) => visible.has(worker.id));
  }, [workers, allRows]);
  const selected = focused && matrix.find(({ worker }) => worker.id === focused.employeeId);
  const day = selected && focused ? selected.cells[focused.index] : undefined;
  const pageTotals = useMemo(() => registerTotals(matrix, dates.length), [matrix, dates.length]);
  const reportTotals = useMemo(
    () => registerTotals(allRows, dates.length),
    [allRows, dates.length],
  );
  const availableColumns =
    attendanceVisible && !salaryVisible
      ? columns.filter(({ key }) =>
          [
            "location",
            "category",
            "recorded",
            "present",
            "absent",
            "leave",
            "regularMinutes",
            "additionalMinutes",
            "overtimeMinutes",
            "payableOvertimeMinutes",
          ].includes(key),
        )
      : columns;
  return (
    <div className="grid min-w-0 gap-2">
      <div role="group" aria-label="Register view" className="flex flex-wrap gap-2">
        {VIEWS.map((option) => (
          <Button
            key={option}
            type="button"
            variant={view === option ? "default" : "outline"}
            aria-pressed={view === option}
            onClick={() => {
              setView(option);
              setFocused(null);
            }}
          >
            {option}
          </Button>
        ))}
      </div>
      {((attendanceVisible && attendance.isPending) || snapshots.isPending) && (
        <p role="status" className="text-sm">
          Loading register…
        </p>
      )}
      {((attendanceVisible && attendance.isError) || snapshots.isError) && (
        <p role="alert" className="text-sm text-destructive">
          Some register values could not load.{" "}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (attendanceVisible) void attendance.refetch();
              void snapshots.refetch();
            }}
          >
            Retry
          </Button>
        </p>
      )}
      {view === "Combined" && (
        <p className="text-xs text-muted-foreground">
          Saved payroll days show hours from the saved calculation. Other days show current
          attendance. Daily earnings exclude monthly adjustments.
        </p>
      )}
      <div
        role="region"
        aria-label={`${view} monthly register`}
        tabIndex={0}
        className="hidden max-h-[65vh] min-w-0 overflow-auto rounded-lg border bg-card sm:block"
      >
        <table className="w-max min-w-full border-separate border-spacing-0 text-xs sm:text-sm">
          <thead className="sticky top-0 z-20 bg-muted">
            <tr>
              <th
                scope="col"
                className="sticky left-0 z-10 min-w-32 border-b border-r bg-muted p-2 text-left sm:min-w-44"
              >
                Employee
              </th>
              <th scope="col" className="min-w-28 border-b p-2 text-left">
                Current Staff Type
              </th>
              <th scope="col" className="min-w-28 border-b p-2 text-left">
                Current Designation
              </th>
              {dates.map((date) => (
                <th scope="col" key={date} className="min-w-24 border-b border-l px-2 py-3">
                  <span aria-label={formatDate(date)}>{date.slice(-2)}</span>
                </th>
              ))}
              {attendanceVisible && (
                <>
                  <th scope="col" className="min-w-28 border-b p-2">
                    Worked
                  </th>
                  <th scope="col" className="min-w-28 border-b p-2">
                    {view === "Combined" ? "Saved payable / current overtime" : "Overtime"}
                  </th>
                </>
              )}
              {salaryVisible && (
                <th scope="col" className="min-w-28 border-b p-2">
                  Daily earnings total
                </th>
              )}
              {availableColumns.map(({ key, title }) => (
                <th scope="col" className="min-w-28 border-b p-2" key={key}>
                  {title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.map(
              ({ worker, staffType, cells, worked, overtime, earned, payrollElsewhere }) => (
                <tr key={worker.id} className="group hover:bg-muted/50">
                  <th
                    scope="row"
                    className="sticky left-0 z-10 max-w-44 border-b border-r bg-card p-2 text-left group-hover:bg-muted"
                  >
                    <Button
                      className="h-auto min-h-9 justify-start whitespace-normal p-0 text-left"
                      variant="link"
                      onClick={() => onEmployee(worker.id)}
                    >
                      {worker.full_name}
                    </Button>
                    <span className="block text-xs font-normal text-muted-foreground">
                      {worker.employee_code}
                    </span>
                    {payrollElsewhere && (
                      <span className="block text-xs">Payroll held at another location</span>
                    )}
                  </th>
                  <td className="max-w-44 border-b p-2">{staffType}</td>
                  <td className="max-w-44 border-b p-2">{worker.designation}</td>
                  {cells.map((cell, index) => (
                    <td key={cell.date} className="border-b border-l p-0 text-center tabular-nums">
                      {((attendanceVisible && (cell.entry || cell.savedBasis)) ||
                        (salaryVisible && cell.earnings !== null)) && (
                        <button
                          type="button"
                          aria-label={`${worker.full_name}, ${formatDate(cell.date)} details`}
                          className="grid min-h-12 w-full content-center gap-0.5 p-2 hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2"
                          onClick={() => setFocused({ employeeId: worker.id, index })}
                        >
                          {attendanceVisible && (cell.entry || cell.savedBasis) && (
                            <span>
                              {cell.minutes !== null && (
                                <span className="block">{hours(cell.minutes)}</span>
                              )}
                              <span className="block text-[11px] text-muted-foreground">
                                {cell.status}
                                {cell.shiftType && ` · ${SHIFT_LABELS[cell.shiftType]}`}
                              </span>
                            </span>
                          )}
                          {salaryVisible && cell.earnings !== null && (
                            <span className={attendanceVisible ? "text-muted-foreground" : ""}>
                              {payrollMoney(cell.earnings)}
                              {!attendanceVisible && cell.shiftType && (
                                <span className="block text-[11px] text-muted-foreground">
                                  {SHIFT_LABELS[cell.shiftType]}
                                </span>
                              )}
                            </span>
                          )}
                        </button>
                      )}
                    </td>
                  ))}
                  {attendanceVisible && (
                    <>
                      <td className="border-b p-2 text-right tabular-nums">{hours(worked)}</td>
                      <td className="border-b p-2 text-right tabular-nums">{hours(overtime)}</td>
                    </>
                  )}
                  {salaryVisible && (
                    <td className="border-b p-2 text-right tabular-nums">
                      {earned === null ? "" : payrollMoney(earned)}
                    </td>
                  )}
                  {availableColumns.map(({ key, number, cell }) => (
                    <td
                      key={key}
                      className={`border-b p-2 ${number ? "text-right tabular-nums" : ""}`}
                    >
                      {cell(worker)}
                    </td>
                  ))}
                </tr>
              ),
            )}
          </tbody>
          <tfoot className="bg-muted font-medium">
            {(
              [
                ["Page totals", pageTotals],
                ["Filtered totals", reportTotals],
              ] as const
            ).map(([label, total]) => (
              <tr key={label}>
                <th scope="row" className="sticky left-0 z-10 border-r bg-muted p-2 text-left">
                  {label}
                </th>
                <td colSpan={2} />
                {total.days.map(({ minutes, earnings }, i) => (
                  <td key={dates[i]} className="border-l p-2 text-center tabular-nums">
                    {attendanceVisible && <div>{hours(minutes)}</div>}
                    {salaryVisible && earnings !== null && <div>{payrollMoney(earnings)}</div>}
                  </td>
                ))}
                {attendanceVisible && (
                  <>
                    <td className="p-2 text-right">{hours(total.minutes)}</td>
                    <td className="p-2 text-right">{hours(total.overtime)}</td>
                  </>
                )}
                {salaryVisible && (
                  <td className="p-2 text-right">
                    {total.earnings === null ? "" : payrollMoney(total.earnings)}
                  </td>
                )}
                {availableColumns.map(({ key }) => (
                  <td key={key} className="p-2 text-right">
                    {key === "net" && total.net !== null ? payrollMoney(total.net) : ""}
                  </td>
                ))}
              </tr>
            ))}
          </tfoot>
        </table>
      </div>
      <div className="grid gap-2 sm:hidden">
        <details className="rounded-md border p-2 text-sm">
          <summary className="cursor-pointer p-1">Page and filtered totals</summary>
          {(
            [
              ["Page totals", pageTotals],
              ["Filtered totals", reportTotals],
            ] as const
          ).map(([label, total]) => (
            <div key={label} className="border-t p-2">
              <p className="font-medium">{label}</p>
              {attendanceVisible && (
                <p>
                  Worked {hours(total.minutes) || "—"} · Overtime {hours(total.overtime) || "—"}
                </p>
              )}
              {salaryVisible && (
                <p>
                  Daily earnings {total.earnings === null ? "—" : payrollMoney(total.earnings)} ·
                  Net payable {total.net === null ? "—" : payrollMoney(total.net)}
                </p>
              )}
              <details>
                <summary className="cursor-pointer p-1">Totals by date</summary>
                <ul className="divide-y">
                  {total.days.map(({ minutes, earnings }, index) => (
                    <li key={dates[index]} className="flex flex-wrap justify-between gap-2 py-1">
                      <span>{formatDate(dates[index]!)}</span>
                      {attendanceVisible && <span>{hours(minutes)}</span>}
                      {salaryVisible && earnings !== null && <span>{payrollMoney(earnings)}</span>}
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          ))}
        </details>
        {matrix.map(({ worker, staffType, worked, earned, cells, payrollElsewhere }) => (
          <section key={worker.id} className="rounded-md border bg-card p-2">
            <Button variant="link" className="px-1" onClick={() => onEmployee(worker.id)}>
              {worker.full_name}
            </Button>
            <p className="px-1 text-xs text-muted-foreground">
              {[worker.employee_code, staffType, worker.designation].filter(Boolean).join(" · ")}
            </p>
            <p className="px-1 text-sm">
              {attendanceVisible && hours(worked)}
              {salaryVisible && earned !== null && ` · ${payrollMoney(earned)}`}
              {payrollElsewhere && "Payroll held at another location"}
            </p>
            <Button
              variant="ghost"
              aria-expanded={expanded === worker.id}
              onClick={() => setExpanded((open) => (open === worker.id ? null : worker.id))}
            >
              Daily breakdown
            </Button>
            {expanded === worker.id && (
              <ul className="divide-y">
                {cells.map((cell, index) => (
                  <li key={cell.date}>
                    <button
                      type="button"
                      className="flex min-h-10 w-full flex-wrap justify-between gap-2 p-2 text-left text-sm"
                      onClick={() => setFocused({ employeeId: worker.id, index })}
                    >
                      {formatDate(cell.date)}
                      {attendanceVisible && (
                        <span className="grid text-right">
                          {cell.minutes !== null && <span>{hours(cell.minutes)}</span>}
                          {cell.status && (
                            <span className="text-xs text-muted-foreground">
                              {cell.status}
                              {cell.shiftType && ` · ${SHIFT_LABELS[cell.shiftType]}`}
                            </span>
                          )}
                        </span>
                      )}
                      {salaryVisible && cell.earnings !== null && (
                        <span>
                          {payrollMoney(cell.earnings)}
                          {!attendanceVisible &&
                            cell.shiftType &&
                            ` · ${SHIFT_LABELS[cell.shiftType]}`}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
      <Dialog
        open={!!day}
        onOpenChange={(open) => {
          if (!open) setFocused(null);
        }}
      >
        {day && selected && (
          <DialogContent>
            <DialogTitle>{selected.worker.full_name}</DialogTitle>
            <DialogDescription>
              {formatDate(day.date)} · {selected.worker.employee_code}
            </DialogDescription>
            {day.shiftType && <p className="text-sm font-medium">{SHIFT_LABELS[day.shiftType]}</p>}
            <p className="text-sm text-muted-foreground">
              Current employee details{" "}
              {[selected.staffType, selected.worker.designation].filter(Boolean).join(" · ")}
            </p>
            {day.savedBasis &&
              day.snapshot?.siteId === site.id &&
              day.minutes !== null &&
              day.currentMinutes !== null &&
              day.minutes !== day.currentMinutes && (
                <p className="text-sm font-medium">
                  Current attendance differs from the saved payroll attendance.
                </p>
              )}
            <dl className="grid grid-cols-2 gap-3 text-sm">
              {attendanceVisible && (
                <>
                  <div>
                    <dt>
                      {!day.savedBasis
                        ? "Current attendance"
                        : selected.savedStatus === "draft"
                          ? "Saved draft attendance"
                          : selected.savedStatus === "historical"
                            ? "Imported salary attendance"
                            : "Finalized payroll attendance"}
                    </dt>
                    <dd>
                      {day.status ||
                        (day.savedBasis ? "Status unavailable" : "No recorded attendance")}
                    </dd>
                  </div>
                  <div>
                    <dt>Actual worked</dt>
                    <dd>{hours(day.minutes)}</dd>
                  </div>
                  {(day.savedBasis
                    ? day.snapshot?.regularPayableMinutes
                    : day.entry?.regularPayableMinutes) !== undefined && (
                    <div>
                      <dt>Fixed regular payable</dt>
                      <dd>
                        {hours(
                          (day.savedBasis
                            ? day.snapshot?.regularPayableMinutes
                            : day.entry?.regularPayableMinutes) ?? null,
                        )}
                      </dd>
                    </div>
                  )}
                  {day.savedBasis && (
                    <>
                      <div>
                        <dt>Saved regular</dt>
                        <dd>{hours(day.snapshot?.regularMinutes ?? null)}</dd>
                      </div>
                      <div>
                        <dt>Saved additional</dt>
                        <dd>{hours(day.snapshot?.additionalMinutes ?? null)}</dd>
                      </div>
                      <div>
                        <dt>Saved payable overtime</dt>
                        <dd>{hours(day.snapshot?.payableOvertimeMinutes ?? null)}</dd>
                      </div>
                    </>
                  )}
                  {day.entry && (
                    <>
                      <div>
                        <dt>Current regular</dt>
                        <dd>{hours(day.entry.regular)}</dd>
                      </div>
                      <div>
                        <dt>Current additional</dt>
                        <dd>{hours(day.entry.additional)}</dd>
                      </div>
                      <div>
                        <dt>Current overtime</dt>
                        <dd>{hours(day.entry.overtime)}</dd>
                      </div>
                      {day.entry.breakMinutes != null && (
                        <div>
                          <dt>Actual break</dt>
                          <dd>{formatDuration(day.entry.breakMinutes)}</dd>
                        </div>
                      )}
                      {day.entry.source && (
                        <div>
                          <dt>Current attendance source</dt>
                          <dd>{day.entry.source.replaceAll("_", " ")}</dd>
                        </div>
                      )}
                      {Object.entries(day.entry.punches ?? {})
                        .filter(([, value]) => value !== null)
                        .map(([label, value]) => (
                          <div key={label}>
                            <dt>{label}</dt>
                            <dd>{formatShiftClock(value)}</dd>
                          </div>
                        ))}
                      {day.entry.remarks && (
                        <div className="col-span-2">
                          <dt>Remarks</dt>
                          <dd>{day.entry.remarks}</dd>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}
              {salaryVisible && (
                <div>
                  <dt>Saved daily earnings</dt>
                  <dd>{day.earnings === null ? "Unavailable" : payrollMoney(day.earnings)}</dd>
                </div>
              )}
              {salaryVisible && day.earnings !== null && day.snapshot && (
                <>
                  <div>
                    <dt>Basic earnings</dt>
                    <dd>{payrollMoney(day.snapshot.regularEarnings)}</dd>
                  </div>
                  <div>
                    <dt>Overtime earnings</dt>
                    <dd>{payrollMoney(day.snapshot.overtimeEarnings)}</dd>
                  </div>
                </>
              )}
            </dl>
            <Button
              className="w-fit"
              variant="outline"
              onClick={() => {
                setFocused(null);
                onEmployee(selected.worker.id);
              }}
            >
              Open salary breakdown
            </Button>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
