import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { withPayroll } from "@/integrations/supabase/payroll-database";
import type { Database, Json } from "@/integrations/supabase/types";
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
        regularMinutes: z.number().int().min(0).max(1440),
        additionalMinutes: z.number().int().min(0).max(1440),
        overtimeMinutes: z.number().int().min(0).max(1440),
        status: z.enum(HISTORICAL_STATUSES),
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
      day.historical = historical;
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
        ...(data.detailedPreview
          ? {
              issues: calculation.issues,
              actualMinutes: calculation.days.reduce((total, day) => total + day.actualMinutes, 0),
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
