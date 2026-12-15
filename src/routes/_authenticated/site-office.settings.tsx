import { nightScheduleValid } from "@/lib/site-shifts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { TimeField } from "@/components/site-office/time-field";
import { Field, PageTitle, WithSite, inputClass } from "@/components/site-office/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { withPayroll } from "@/integrations/supabase/payroll-database";
import type { Json } from "@/integrations/supabase/types";
import { canAdministerSites } from "@/lib/access";
import {
  dhakaNow,
  formatClockText,
  formatDate,
  resolvePolicy,
  DEFAULT_NIGHT_SHIFT,
  toMinutes,
  type Policy,
} from "@/lib/attendance-rules";
import { friendlyError, soKeys, unwrap, type Site } from "@/lib/site-office";

export const Route = createFileRoute("/_authenticated/site-office/settings")({
  beforeLoad: ({ context }) => {
    if (!canAdministerSites(context.access)) throw redirect({ to: "/access-denied" });
  },
  head: () => ({
    meta: [
      { title: "Attendance settings — SIMEX Attendance System" },
      { name: "description", content: "Review site schedules and attendance rules for SIMEX." },
      { property: "og:title", content: "Attendance settings — SIMEX Attendance System" },
      {
        property: "og:description",
        content: "Review site schedules and attendance rules for SIMEX.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: () => <WithSite>{(site) => <SettingsView key={site.id} site={site} />}</WithSite>,
});

const TIMES: {
  key:
    | "morningOpen"
    | "morningStart"
    | "morningEnd"
    | "afternoonOpen"
    | "afternoonStart"
    | "regularEnd"
    | "overtimeThreshold";
  label: string;
}[] = [
  { key: "morningOpen", label: "Morning check-in opens" },
  { key: "morningStart", label: "Morning work starts" },
  { key: "morningEnd", label: "Morning checkout" },
  { key: "afternoonOpen", label: "Afternoon check-in opens" },
  { key: "afternoonStart", label: "Afternoon work starts" },
  { key: "regularEnd", label: "Regular final checkout" },
  { key: "overtimeThreshold", label: "Last checkout without overtime" },
];
const NUMBERS: {
  key: "graceMin" | "maxDailyMinutes" | "photoWindowMin" | "teamMaxSize";
  label: string;
  hint: string;
  min: number;
  max: number;
}[] = [
  {
    key: "graceMin",
    label: "Late grace (minutes)",
    hint: "Minutes after the start time before a worker counts as late.",
    min: 0,
    max: 120,
  },
  {
    key: "maxDailyMinutes",
    label: "Long-day warning (minutes)",
    hint: "Warn when a worker's recorded time in one day is more than this.",
    min: 60,
    max: 1440,
  },
  {
    key: "photoWindowMin",
    label: "Photograph window (minutes)",
    hint: "How old a photograph may be when attendance is submitted.",
    min: 1,
    max: 120,
  },
  {
    key: "teamMaxSize",
    label: "Recommended team size",
    hint: "Teams above this size are flagged.",
    min: 1,
    max: 200,
  },
];

function SettingsView({ site }: { site: Site }) {
  const queryClient = useQueryClient();
  const [policy, setPolicy] = useState<Policy>(() => resolvePolicy(site.policy));
  const today = dhakaNow().date;
  const [effective, setEffective] = useState(today);
  const [busy, setBusy] = useState(false);
  const versions = useQuery({
    queryKey: ["site-office", "policy-versions", site.id],
    queryFn: async () =>
      unwrap(
        await supabase
          .from("site_policy_versions")
          .select("*")
          .eq("site_id", site.id)
          .order("effective_from", { ascending: false })
          .order("created_at", { ascending: false })
          .limit(20),
      ),
  });
  const save = async () => {
    if (policy.nightShift && !nightScheduleValid(policy.nightShift))
      return void toast.error(
        "Use an evening start, an ordered break, and a morning end for Night Shift.",
      );
    const order = TIMES.map((t) => toMinutes(policy[t.key]));
    if (order.some((m, i) => i > 0 && m < (order[i - 1] ?? 0)))
      return void toast.error("The times must be in order through the day.");
    for (const n of NUMBERS)
      if (!Number.isInteger(policy[n.key]) || policy[n.key] < n.min || policy[n.key] > n.max)
        return void toast.error(`${n.label} must be between ${n.min} and ${n.max}.`);
    if (!effective || effective > today)
      return void toast.error("Choose today or an earlier date.");
    setBusy(true);
    const { error } = await withPayroll(supabase).rpc("save_site_shift_policy", {
      p_site: site.id,
      p_effective: effective,
      p_policy: {
        ...policy,
        nightShift: policy.nightShift ?? DEFAULT_NIGHT_SHIFT,
      } as unknown as Json,
    });
    setBusy(false);
    if (error)
      return void toast.error("The rules were not saved.", { description: friendlyError(error) });
    toast.success(`Attendance rules saved from ${formatDate(effective)}.`);
    await queryClient.invalidateQueries({ queryKey: soKeys.all });
    await versions.refetch();
  };
  return (
    <div className="max-w-3xl">
      <PageTitle
        title="Attendance settings"
        description={`Working hours and overtime rules for ${site.name}. Times are in Bangladesh time (Asia/Dhaka).`}
      />
      <Field
        label="Effective from"
        htmlFor="set-effective"
        hint="Applies from this work date until the next saved version. Existing finalized payroll is preserved."
      >
        <Input
          id="set-effective"
          className="mb-4 max-w-xs"
          type="date"
          max={today}
          value={effective}
          onChange={(event) => {
            const date = event.target.value;
            setEffective(date);
            const previous = versions.data?.find((version) => version.effective_from <= date);
            setPolicy(resolvePolicy(date === today ? site.policy : (previous?.policy ?? {})));
          }}
        />
      </Field>
      <section className="rounded-lg border bg-card p-4">
        <h2 className="mb-3 text-sm font-semibold">Day Shift schedule</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {TIMES.map((t) => (
            <Field key={t.key} label={t.label} htmlFor={`set-${t.key}`}>
              <TimeField
                id={`set-${t.key}`}
                label={t.label}
                value={policy[t.key]}
                onChange={(v) => setPolicy((p) => ({ ...p, [t.key]: v }))}
              />
            </Field>
          ))}
        </div>
      </section>
      <section className="mt-4 rounded-lg border bg-card p-4">
        <h2 className="mb-3 text-sm font-semibold">Night Shift schedule</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {(
            [
              ["start", "Night Shift starts"],
              ["breakStart", "Night break starts"],
              ["breakEnd", "Night break ends"],
              ["end", "Night Shift ends"],
            ] as const
          ).map(([key, label]) => (
            <Field key={key} label={label} htmlFor={`night-${key}`}>
              <TimeField
                id={`night-${key}`}
                label={label}
                value={(policy.nightShift ?? DEFAULT_NIGHT_SHIFT)[key]}
                onChange={(value) =>
                  setPolicy((p) => ({
                    ...p,
                    nightShift: { ...(p.nightShift ?? DEFAULT_NIGHT_SHIFT), [key]: value },
                  }))
                }
              />
            </Field>
          ))}
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          Overtime starts at the Night Shift end time. Saving these shift rules uses the normal
          hourly rate for overtime in both shifts.
        </p>
      </section>
      <section className="mt-4 rounded-lg border bg-card p-4">
        <h2 className="mb-3 text-sm font-semibold">Overtime</h2>
        <Field
          label="How overtime is counted"
          htmlFor="set-method"
          hint={`After-shift overtime applies only when checkout passes ${formatClockText(policy.overtimeThreshold)}. Worked-break eligibility is configured separately.`}
        >
          <select
            id="set-method"
            className={inputClass}
            value={policy.overtimeMethod}
            onChange={(e) =>
              setPolicy((p) => ({
                ...p,
                overtimeMethod:
                  e.target.value === "from_regular_end" ? "from_regular_end" : "after_threshold",
              }))
            }
          >
            <option value="after_threshold">
              Only the time after {formatClockText(policy.overtimeThreshold)}
            </option>
            <option value="from_regular_end">
              From {formatClockText(policy.regularEnd)}, once the worker stays past{" "}
              {formatClockText(policy.overtimeThreshold)}
            </option>
          </select>
        </Field>
        <label className="mt-3 flex min-h-10 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={policy.workedBreakOvertime ?? false}
            onChange={(e) => setPolicy((p) => ({ ...p, workedBreakOvertime: e.target.checked }))}
          />
          Count recorded work during scheduled breaks as eligible overtime
        </label>
      </section>
      <section className="mt-4 rounded-lg border bg-card p-4">
        <h2 className="mb-3 text-sm font-semibold">Other rules</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {NUMBERS.map((n) => (
            <Field key={n.key} label={n.label} htmlFor={`set-${n.key}`} hint={n.hint}>
              <Input
                id={`set-${n.key}`}
                className="h-11"
                inputMode="numeric"
                value={String(policy[n.key])}
                onChange={(e) =>
                  setPolicy((p) => ({
                    ...p,
                    [n.key]: Number(e.target.value.replace(/\D/g, "") || 0),
                  }))
                }
              />
            </Field>
          ))}
        </div>
      </section>
      <Button
        type="button"
        className="mt-4 h-12 w-full sm:w-auto"
        disabled={busy}
        onClick={() => void save()}
      >
        {busy ? "Saving…" : "Save rules"}
      </Button>
      <h2 className="mb-2 mt-6 text-sm font-semibold">Rule history</h2>
      <ul className="grid gap-1 text-sm text-muted-foreground">
        {(versions.data ?? []).map((v) => {
          const p = resolvePolicy(v.policy);
          return (
            <li key={v.id}>
              From {formatDate(v.effective_from)}: work {formatClockText(p.morningStart)} –{" "}
              {formatClockText(p.morningEnd)} and {formatClockText(p.afternoonStart)} –{" "}
              {formatClockText(p.regularEnd)}, overtime{" "}
              {p.overtimeMethod === "after_threshold"
                ? `after ${formatClockText(p.overtimeThreshold)}`
                : `from ${formatClockText(p.regularEnd)} past ${formatClockText(p.overtimeThreshold)}`}
              <br />
              Night Shift {formatClockText((p.nightShift ?? DEFAULT_NIGHT_SHIFT).start)} to{" "}
              {formatClockText((p.nightShift ?? DEFAULT_NIGHT_SHIFT).end)} next day ·{" "}
              {p.normalRateOvertime
                ? "Both shifts use 1.0×"
                : "Night uses 1.0×. Day uses its existing payroll rate."}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
