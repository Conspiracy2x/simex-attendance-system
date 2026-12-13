import { formatDuration } from "../attendance-rules";
import { formatMoney, roundRatio } from "./money";

export type SalaryRevision = {
  id: string;
  effective_from: string;
  category: string;
  method: string;
  custom_basis?: string | null;
  monthly_basic: string;
  monthly_minutes?: number;
  salary_days?: number;
  standard_daily_minutes?: number;
  daily_minutes?: number;
  hourly_rate?: string | null;
  daily_rate?: string | null;
  overtime_rate?: string | null;
  allowances?: { id: string; basis: string; amount: string | number }[];
};

export const payrollMoney = (value?: string | bigint | null) =>
  value == null ? "—" : `BDT ${formatMoney(BigInt(value))}`;

const methodNames: Record<string, string> = {
  monthly: "Monthly salary",
  hourly: "Paid by the hour",
  daily: "Paid by the day",
  custom: "Custom calculation",
};
export const salaryMethodName = (method: string) => methodNames[method] ?? method;

export function hoursAndMinutes(minutes?: number | null) {
  return minutes == null ? "—" : formatDuration(minutes);
}

export function salaryRates(revision: SalaryRevision) {
  const basic = BigInt(revision.monthly_basic);
  return {
    hourly:
      revision.hourly_rate ??
      (revision.monthly_minutes ? roundRatio(basic * 60n, BigInt(revision.monthly_minutes)) : null),
    daily:
      revision.daily_rate ??
      (revision.salary_days ? roundRatio(basic, BigInt(revision.salary_days)) : null),
  };
}
