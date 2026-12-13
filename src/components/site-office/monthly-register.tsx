import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { withPayroll } from "@/integrations/supabase/payroll-database";
import { datesBetween, formatDate, formatDuration, STATUS_TEXT } from "@/lib/attendance-rules";
import { loadMonthlyAttendance } from "@/lib/monthly-attendance";
import { savedDayEarnings, type SalaryRecord } from "@/lib/monthly-workbooks";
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
  calculation: SalaryRecord["calculation"] | null;
};
export type RegisterColumn = {
  key: string;
  title: string;
  number?: boolean;
  cell: (worker: SalaryRegisterWorker) => ReactNode;
};
const hours = (minutes: number | null) => (minutes === null ? "" : formatDuration(minutes));
function knownTotal<T extends number | bigint>(
  values: (T | null)[],
  zero: T,
  add: (a: T, b: T) => T,
) {
  const known = values.filter((value): value is T => value !== null);
  return known.length ? known.reduce(add, zero) : null;
}
const totalHours = (values: (number | null)[]) => knownTotal(values, 0, (a, b) => a + b);
const totalMoney = (values: (bigint | null)[]) => knownTotal(values, 0n, (a, b) => a + b);

export function MonthlyRegister({
  site,
  month,
  workers,
  columns,
  onEmployee,
}: {
  site: Site;
  month: string;
  workers: SalaryRegisterWorker[];
  columns: RegisterColumn[];
  onEmployee: (id: string) => void;
}) {
  const { now, access } = useSiteOffice();
  const scope = usePayrollScope();
  const [view, setView] = useState<View>("Combined");
  const [focused, setFocused] = useState<{ employeeId: string; index: number } | null>(null);
  const attendanceVisible = view !== "Salary";
  const salaryVisible = view !== "Attendance";
  const { from, to } = monthRange(month);
  const dates = datesBetween(from, to);
  const ids = useMemo(() => workers.map(({ id }) => id).sort(), [workers]);
  const attendance = useQuery({
    queryKey: [...soKeys.days(site.id, from, to), "monthly-register", access.userId],
    enabled: attendanceVisible,
    queryFn: () => loadMonthlyAttendance(site, month, now),
  });
  const snapshots = useQuery({
    queryKey: [...scope, "monthly-register-days", from, ids],
    queryFn: async () => {
      const { data, error } = await withPayroll(supabase).rpc("payroll_monthly_register_days", {
        p_site: site.id,
        p_month: from,
        p_workers: ids,
      });
      if (error) throw error;
      return data as unknown as SavedDays[];
    },
    retry: false,
    gcTime: 0,
  });

  const attendanceById = new Map(attendance.data?.map((person) => [person.id, person.days]));
  const savedById = new Map(snapshots.data?.map((entry) => [entry.employeeId, entry]));
  const matrix = workers.map((worker) => {
    const saved = savedById.get(worker.id);
    const actual = new Map(attendanceById.get(worker.id)?.map((day) => [day.date, day]));
    const computed = new Map(saved?.calculation?.days?.map((day) => [day.date, day]));
    const cells = dates.map((date, index) => {
      const entry = actual.get(date);
      const snapshot = computed.get(date);
      const minutes =
        entry && !["incomplete", "in_progress", "pending"].includes(entry.status)
          ? entry.regular + entry.additional + entry.overtime
          : null;
      const earnings = savedDayEarnings(
        saved?.status ?? null,
        saved?.calculation ?? null,
        snapshot,
        index,
      );
      const status =
        entry?.label ??
        (entry ? (STATUS_TEXT[entry.status as keyof typeof STATUS_TEXT] ?? entry.status) : "");
      return { date, entry, minutes, earnings, status, snapshot };
    });
    return {
      worker,
      staffType: saved?.staffType,
      cells,
      worked: totalHours(cells.map((cell) => cell.minutes)),
      overtime: totalHours(
        cells.map((cell) => (cell.minutes === null ? null : (cell.entry?.overtime ?? null))),
      ),
      earned: totalMoney(cells.map((cell) => cell.earnings)),
    };
  });
  const selected = focused && matrix.find(({ worker }) => worker.id === focused.employeeId);
  const day = selected && focused ? selected.cells[focused.index] : undefined;
  const dailyTotals = dates.map((_, i) => ({
    minutes: totalHours(matrix.map(({ cells }) => cells[i]?.minutes ?? null)),
    earnings: totalMoney(matrix.map(({ cells }) => cells[i]?.earnings ?? null)),
  }));
  const pageEarnings = totalMoney(matrix.map((row) => row.earned));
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
      <div
        role="region"
        aria-label={`${view} monthly register`}
        tabIndex={0}
        className="max-h-[65vh] min-w-0 overflow-auto rounded-lg border bg-card"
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
                Staff Type
              </th>
              <th scope="col" className="min-w-28 border-b p-2 text-left">
                Designation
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
                    Overtime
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
            {matrix.map(({ worker, staffType, cells, worked, overtime, earned }) => (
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
                </th>
                <td className="max-w-44 border-b p-2">{staffType}</td>
                <td className="max-w-44 border-b p-2">{worker.designation}</td>
                {cells.map((cell, index) => (
                  <td key={cell.date} className="border-b border-l p-0 text-center tabular-nums">
                    {((attendanceVisible && cell.entry) ||
                      (salaryVisible && cell.earnings !== null)) && (
                      <button
                        type="button"
                        aria-label={`${worker.full_name}, ${formatDate(cell.date)} details`}
                        className="grid min-h-12 w-full content-center gap-0.5 p-2 hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2"
                        onClick={() => setFocused({ employeeId: worker.id, index })}
                      >
                        {attendanceVisible && cell.entry && (
                          <span>
                            {cell.minutes !== null && cell.minutes > 0 && (
                              <span className="block">{hours(cell.minutes)}</span>
                            )}
                            <span className="block text-[11px] text-muted-foreground">
                              {cell.status}
                            </span>
                          </span>
                        )}
                        {salaryVisible && cell.earnings !== null && (
                          <span className={attendanceVisible ? "text-muted-foreground" : ""}>
                            {payrollMoney(cell.earnings)}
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
            ))}
          </tbody>
          <tfoot className="bg-muted font-medium">
            <tr>
              <th scope="row" className="sticky left-0 z-10 border-r bg-muted p-2 text-left">
                Page totals
              </th>
              <td colSpan={2} />
              {dailyTotals.map(({ minutes, earnings }, i) => (
                <td key={dates[i]} className="border-l p-2 text-center tabular-nums">
                  {attendanceVisible && <div>{hours(minutes)}</div>}
                  {salaryVisible && earnings !== null && <div>{payrollMoney(earnings)}</div>}
                </td>
              ))}
              {attendanceVisible && (
                <>
                  <td className="p-2 text-right tabular-nums">
                    {hours(totalHours(matrix.map((row) => row.worked)))}
                  </td>
                  <td className="p-2 text-right tabular-nums">
                    {hours(totalHours(matrix.map((row) => row.overtime)))}
                  </td>
                </>
              )}
              {salaryVisible && (
                <td className="p-2 text-right tabular-nums">
                  {pageEarnings === null ? "" : payrollMoney(pageEarnings)}
                </td>
              )}
              {!!availableColumns.length && <td colSpan={availableColumns.length} />}
            </tr>
          </tfoot>
        </table>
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
            <DialogDescription>{formatDate(day.date)}</DialogDescription>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              {attendanceVisible && (
                <>
                  <div>
                    <dt>Attendance</dt>
                    <dd>{day.status || "No recorded attendance"}</dd>
                  </div>
                  <div>
                    <dt>Worked</dt>
                    <dd>{hours(day.minutes)}</dd>
                  </div>
                  {day.entry && (
                    <>
                      <div>
                        <dt>Regular</dt>
                        <dd>{hours(day.entry.regular)}</dd>
                      </div>
                      <div>
                        <dt>Additional</dt>
                        <dd>{hours(day.entry.additional)}</dd>
                      </div>
                      <div>
                        <dt>Overtime</dt>
                        <dd>{hours(day.entry.overtime)}</dd>
                      </div>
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
