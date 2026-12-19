import type { SupabaseClient } from "@supabase/supabase-js";
import { employeeShiftPolicy } from "@/lib/employee-work-policy";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { withPayroll } from "@/integrations/supabase/payroll-database";
import type { Database, Json } from "@/integrations/supabase/types";
import { resolvePolicy } from "@/lib/attendance-rules";
import { resolveShiftTimeline } from "@/lib/site-shifts";
import { manualWorkMinutes } from "@/lib/manual-work-minutes";
import { HISTORICAL_STATUSES } from "./historical-types";
import { evaluatePayroll, type PayrollEvidence } from "./evaluate";

const payrollTarget = z.object({ site: z.uuid(), month: z.iso.date() });
const payrollRequest = payrollTarget.extend({
  employeeId: z.uuid(),
  preview: z.boolean().optional(),
  detailedPreview: z.boolean().optional(),
  historicalPreview: z
    .array(
      z.object({
        date: z.iso.date(),
        shiftType: z.enum(["day", "night"]).nullish(),
        regularMinutes: z.number().int().min(0).max(1440),
        additionalMinutes: z.number().int().min(0).max(1440),
        overtimeMinutes: z.number().int().min(0).max(1440),
        status: z.enum(HISTORICAL_STATUSES),
        breakMinutes: z.number().int().min(0).max(1439).nullish(),
        punches: z
          .object({
            mi: z.number().int().min(0).max(1439).nullable(),
            mo: z.number().int().min(0).max(1439).nullable(),
            ai: z.number().int().min(0).max(1439).nullable(),
            fo: z.number().int().min(0).max(1439).nullable(),
            workbookValidated: z.literal(true).optional(),
            breakMinutes: z.number().int().min(0).max(1439).optional(),
          })
          .nullable()
          .optional(),
      }),
    )
    .max(31)
    .optional(),
  approvalRevision: z.number().int().positive().optional(),
});

async function calculateForRequest(
  context: { supabase: SupabaseClient<Database>; userId: string },
  data: z.infer<typeof payrollRequest>,
) {
  const approve = !data.preview && data.approvalRevision !== undefined;
  const { data: source, error } = await withPayroll(context.supabase).rpc("payroll_request", {
    site: data.site,
    operation: "inputs",
    payload: { employeeId: data.employeeId, month: data.month, approve },
  });
  if (error) return { ok: false as const, message: error.message };
  const { evidence, fingerprint } = source as unknown as {
    evidence: PayrollEvidence;
    fingerprint: string;
  };
  if (data.preview && data.historicalPreview?.length) {
    const rows = new Map(data.historicalPreview.map((row) => [row.date, row]));
    let applied = 0;
    for (const day of evidence.days) {
      const historical = rows.get(day.date);
      if (
        !historical ||
        day.siteId !== data.site ||
        day.pending ||
        day.collision ||
        day.historical ||
        day.historicalConflict ||
        day.evidence?.length ||
        Object.keys(day.events).length
      )
        continue;
      const total =
        historical.regularMinutes + historical.additionalMinutes + historical.overtimeMinutes;
      if (
        total > 1440 ||
        total > 0 !== (historical.status === "present" || historical.status === "half_day")
      )
        continue;
      day.historical = { ...historical, source: "excel" };
      applied++;
    }
    if (applied !== data.historicalPreview.length)
      return {
        ok: false as const,
        message:
          "One or more uploaded days now conflict with saved attendance or the employee’s work site. Check the import again.",
      };
  }
  const calculation = evaluatePayroll(evidence);
  if (data.preview) {
    return {
      ok: true as const,
      estimate: {
        inputFingerprint: fingerprint,
        net: calculation.net.toString(),
        regular: calculation.regular.toString(),
        overtime: calculation.overtime.toString(),
        allowances: calculation.allowances.toString(),
        deductions: calculation.deductions.toString(),
        regularMinutes: calculation.days.reduce((total, day) => total + day.regularMinutes, 0),
        overtimeMinutes: calculation.days.reduce(
          (total, day) => total + day.payableOvertimeMinutes,
          0,
        ),
        issueCount: calculation.issues.length,
        attendanceDays: evidence.days.filter(
          (day) => day.historical || Object.values(day.events).some(Boolean),
        ).length,
        missingPolicy: evidence.days.some((day) => !day.payrollPolicy),
        unconfirmedPolicy: evidence.days.some(
          (day) => day.payrollPolicy && !day.payrollPolicy.confirmed_at,
        ),
        ...(data.detailedPreview
          ? {
              issues: calculation.issues,
              actualMinutes: calculation.days.reduce(
                (total, day) => total + (day.actualMinutes ?? 0),
                0,
              ),
              payableMinutes: calculation.days.reduce(
                (total, day) => total + day.payableMinutes,
                0,
              ),
              days: calculation.days.map((day) => ({
                date: day.date,
                attendanceSource: day.attendanceSource ?? "live",
                actualMinutes: day.actualMinutes,
                payableMinutes: day.payableMinutes,
                payableOvertimeMinutes: day.payableOvertimeMinutes,
                regularEarnings: day.regularEarnings.toString(),
                overtimeEarnings: day.overtimeEarnings.toString(),
                net: day.net.toString(),
              })),
            }
          : {}),
      },
    };
  }
  const result = JSON.parse(
    JSON.stringify(calculation, (_key, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
  ) as Json;
  // Only this verified server handler can persist authoritative calculated amounts.
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const stored = await withPayroll(supabaseAdmin).rpc("payroll_store", {
    site: data.site,
    worker: data.employeeId,
    period: data.month,
    fingerprint,
    result,
    approve,
    expected_revision: data.approvalRevision ?? null,
    actor: context.userId,
  });
  return stored.error
    ? { ok: false as const, message: stored.error.message }
    : { ok: true as const };
}

export const runPayroll = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(payrollRequest)
  .handler(({ context, data }) => calculateForRequest(context, data));

export const runPayrollBatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(payrollTarget.extend({ employeeIds: z.array(z.uuid()).min(1).max(20) }))
  .handler(async ({ context, data }) => {
    const results: { employeeId: string; error?: string }[] = [];
    const employees = [...new Set(data.employeeIds)];
    for (let index = 0; index < employees.length; index += 4) {
      results.push(
        ...(await Promise.all(
          employees.slice(index, index + 4).map(async (employeeId) => {
            const result = await calculateForRequest(context, {
              site: data.site,
              month: data.month,
              employeeId,
            });
            return result.ok ? { employeeId } : { employeeId, error: result.message };
          }),
        )),
      );
    }
    return results;
  });

// Preview a single reviewed day using the normal calculator. This path never stores payroll.
export const previewManualDaySalary = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      site: z.uuid(),
      employeeId: z.uuid(),
      row: z.object({
        date: z.iso.date(),
        shiftType: z.enum(["day", "night"]).nullish(),
        breakMinutes: z.number().int().min(0).max(1439).nullish(),
        status: z.enum(HISTORICAL_STATUSES),
        regularMinutes: z.number().int().min(0).max(1440),
        additionalMinutes: z.number().int().min(0).max(1440),
        overtimeMinutes: z.number().int().min(0).max(1440),
        punches: z
          .object({
            mi: z.number().int().min(0).max(1439).nullable(),
            mo: z.number().int().min(0).max(1439).nullable(),
            ai: z.number().int().min(0).max(1439).nullable(),
            fo: z.number().int().min(0).max(1439).nullable(),
            oi: z.number().int().min(0).max(1439).nullable().optional(),
            oo: z.number().int().min(0).max(1439).nullable().optional(),
          })
          .nullish(),
      }),
    }),
  )
  .handler(async ({ context, data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: source, error } = await withPayroll(supabaseAdmin).rpc("manual_salary_inputs", {
      p_actor: context.userId,
      p_site: data.site,
      p_worker: data.employeeId,
      p_date: data.row.date,
    });
    if (error || !source)
      throw new Error("Salary preview is unavailable with your current access.");
    const evidence = source as unknown as PayrollEvidence;
    const day = evidence.days.find((candidate) => candidate.date === data.row.date);
    if (
      !day ||
      day.siteId !== data.site ||
      data.row.date > evidence.today ||
      day.pending ||
      day.collision ||
      day.historical ||
      day.historicalConflict ||
      day.evidence?.length ||
      Object.keys(day.events).length
    )
      throw new Error("This day needs attendance review before salary can be estimated.");
    if (!day.payrollPolicy?.confirmed_at)
      throw new Error("A confirmed payroll policy is required to estimate salary.");
    const punches = data.row.punches && {
      ...data.row.punches,
      oi: data.row.punches.oi ?? null,
      oo: data.row.punches.oo ?? null,
    };
    const shift = data.row.shiftType ?? "day";
    const policy = employeeShiftPolicy(resolvePolicy(day.attendancePolicy), shift, day.workPolicy);
    const amounts =
      punches && day.workPolicy?.method !== "recorded" && day.workPolicy?.method !== "fixed_pay"
        ? manualWorkMinutes(resolveShiftTimeline(punches, shift), policy, data.row.breakMinutes)
        : data.row;
    if (
      !amounts ||
      amounts.regularMinutes + amounts.additionalMinutes + amounts.overtimeMinutes > 1440
    )
      throw new Error("Review the working times before estimating salary.");
    day.historical = { ...data.row, ...amounts, punches, source: "manual" };
    // For a current-day preview only, close the date in this in-memory calculation.
    if (data.row.date === evidence.today) {
      evidence.today = new Date(Date.parse(evidence.today) + 86400000).toISOString().slice(0, 10);
    }
    const calculation = evaluatePayroll(evidence);
    const result = calculation.days.find((entry) => entry.date === day.date);
    if (!result) throw new Error("Check the salary structure and attendance for this date.");
    return {
      regular: result.regularEarnings.toString(),
      overtime: result.overtimeEarnings.toString(),
      estimatedPay: result.net.toString(),
      overtimePending: calculation.issues.some(
        (issue) => issue.startsWith(day.date) && issue.includes("overtime approval is pending"),
      ),
    };
  });
