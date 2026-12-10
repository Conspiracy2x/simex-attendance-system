import { field } from "./form-values";
import { formatMoney, parseMoney, roundRatio } from "./money";

export const OVERTIME_METHODS = [
  { value: "multiplier", label: "Hourly Rate Multiplier" },
  { value: "fixed", label: "Fixed Hourly Rate" },
] as const;

export const OVERTIME_ELIGIBILITY = [
  { value: "attendance_policy", label: "Use the site’s attendance threshold" },
  { value: "approved_minutes", label: "Use approved overtime minutes" },
] as const;

export type SavedPayrollPolicy = {
  id: string;
  effective_from: string;
  confirmed_at: string | null;
  overtime_basis: (typeof OVERTIME_ELIGIBILITY)[number]["value"];
  overtime_fixed: number | string | null;
  overtime_bps: number | null;
  approval_required: boolean;
  pay_leave: boolean;
  pay_holidays: boolean;
  pay_additional: boolean;
};

export function readOvertimeRate(method: string, value: string) {
  if (method === "fixed") {
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(value))
      throw new Error(
        "Enter a fixed overtime rate from BDT 0 to 999,999,999,999.99, with up to two decimal places.",
      );
    return { fixed: parseMoney(value).toString(), bps: null };
  }

  if (method === "multiplier") {
    const parts = /^(\d+)(?:\.(\d{1,4}))?$/.exec(value);
    const bps = parts ? Number(parts[1]) * 10_000 + Number((parts[2] ?? "").padEnd(4, "0")) : 0;
    if (bps < 1 || bps > 100_000)
      throw new Error(
        "Enter an overtime multiplier from 0.0001 to 10, with up to four decimal places.",
      );
    return { fixed: null, bps };
  }

  throw new Error("Choose an overtime calculation method.");
}

export function overtimeExample(method: string, value: string) {
  if (!value) return null;
  try {
    const rate = readOvertimeRate(method, value);
    const base = 10_000n;
    const hours = 2n;
    if (rate.fixed !== null)
      return `BDT ${formatMoney(BigInt(rate.fixed))} per hour × 2 overtime hours = BDT ${formatMoney(BigInt(rate.fixed) * hours)}`;
    const total = roundRatio(base * BigInt(rate.bps) * hours, 10_000n);
    return `BDT 100.00 regular hourly rate × ${rate.bps / 10_000} × 2 overtime hours = BDT ${formatMoney(total)}`;
  } catch {
    return null;
  }
}

export function payrollPolicyDraft(data: FormData, existingDates: ReadonlySet<string>) {
  const effectiveFrom = field(data, "date");
  const date = new Date(`${effectiveFrom}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) ||
    effectiveFrom.startsWith("0000-") ||
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== effectiveFrom
  )
    throw new Error("Choose a valid effective date.");
  if (existingDates.has(effectiveFrom))
    throw new Error(
      "This site already has a policy starting on that date. Choose a different date.",
    );

  const overtimeBasis = field(data, "eligibility");
  if (!OVERTIME_ELIGIBILITY.some(({ value }) => value === overtimeBasis))
    throw new Error("Choose which hours qualify for overtime.");

  const method = field(data, "method");
  return {
    effectiveFrom,
    overtimeBasis,
    ...readOvertimeRate(method, field(data, method)),
    approvalRequired: data.has("approval"),
    payLeave: data.has("leave"),
    payHolidays: data.has("holidays"),
    payAdditional: data.has("additional"),
  };
}

export function policySaveMessage(error: unknown, action: "save" | "confirm") {
  const message = error instanceof Error ? error.message : "";
  if (/duplicate key|policies_site_id_effective_from_key/i.test(message))
    return "This site already has a policy starting on that date. Choose a different date.";
  if (/draft policy is no longer available/i.test(message))
    return "This draft is no longer available to confirm. Reload the policy list and check its status.";
  if (/access denied|permission denied|not authorized/i.test(message))
    return "Your account does not have permission to make this policy change at this site.";
  if (/fetch|network|connection/i.test(message))
    return "Check your connection and reload the policy list before trying again.";
  if (/overtime_bps|overtime_fixed|amount/i.test(message))
    return "Check that the overtime rate is inside the range shown, then try again.";
  return action === "save"
    ? "The draft could not be saved. Check the settings and try again."
    : "The policy could not be confirmed. Reload the policy list and try again.";
}
