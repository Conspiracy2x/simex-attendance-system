import type { ReactNode } from "react";

import { hoursAndMinutes, payrollMoney } from "@/lib/payroll/presentation";
import { Pill } from "./ui";

const statusNames: Record<string, string> = {
  draft: "Draft",
  approved: "Approved · unpaid",
  partially_paid: "Partly paid",
  paid: "Paid",
  historical: "Imported history",
};

export function PayrollStatus({
  status,
  configured,
}: {
  status?: string | null;
  configured: boolean;
}) {
  return (
    <Pill
      tone={status === "paid" ? "good" : status === "draft" || !configured ? "warn" : "neutral"}
    >
      {status ? (statusNames[status] ?? status) : configured ? "Not calculated" : "Salary missing"}
    </Pill>
  );
}

export function PayrollFigures({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-2 gap-2 md:grid-cols-3">
      {items.map(([label, value]) => (
        <div key={label} className="min-w-0 rounded-lg border bg-card px-3 py-2.5">
          <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
          <dd className="mt-1 break-words text-sm font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DailyPayroll({
  days,
  dateLabel,
}: {
  days: Record<string, string | number | null>[];
  dateLabel?: (date: string) => ReactNode;
}) {
  return (
    <details className="rounded-lg border bg-card p-3">
      <summary className="cursor-pointer py-1 text-sm font-medium">
        Daily earnings and hours
      </summary>
      <ul className="mt-2 max-h-96 divide-y overflow-y-auto text-sm">
        {days.map((day) => (
          <li key={day["date"]} className="grid gap-1 py-2 sm:grid-cols-2">
            <span className="font-medium">
              {dateLabel ? dateLabel(String(day["date"])) : day["date"]}
              <span className="ml-2">{payrollMoney(day["net"]?.toString())}</span>
            </span>
            <span className="text-muted-foreground sm:text-right">
              {day["attendanceSource"] === "manual" && "Manual attendance · "}
              {day["attendanceSource"] === "head_office" && "Office attendance · "}
              {day["attendanceSource"] === "head_office_excel" && "Office Excel import · "}
              {["historical", "excel"].includes(String(day["attendanceSource"])) &&
                "Excel import · "}
              Actual{" "}
              {day["actualMinutes"] === null
                ? "not recorded"
                : hoursAndMinutes(Number(day["actualMinutes"] ?? 0))}{" "}
              · Paid hours {hoursAndMinutes(Number(day["payableMinutes"] ?? 0))} · Overtime{" "}
              {hoursAndMinutes(Number(day["payableOvertimeMinutes"] ?? 0))}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
