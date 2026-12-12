import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { useSiteOffice } from "@/components/site-office/context";
import { useRange } from "@/components/site-office/use-range";
import {
  Empty,
  Field,
  PageTitle,
  Pill,
  Stat,
  WithSite,
  decisionTone,
  inputClass,
} from "@/components/site-office/ui";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import {
  datesBetween,
  formatClock,
  formatClockText,
  formatDuration,
  resolvePolicy,
} from "@/lib/attendance-rules";
import {
  fetchOvertimeDecisions,
  friendlyError,
  monthRange,
  soKeys,
  summarize,
  type Site,
} from "@/lib/site-office";

export const Route = createFileRoute("/_authenticated/site-office/overtime")({
  head: () => ({
    meta: [
      { title: "Overtime — SIMEX Attendance System" },
      { name: "description", content: "Review SIMEX worker overtime and approval decisions." },
      { property: "og:title", content: "Overtime — SIMEX Attendance System" },
      {
        property: "og:description",
        content: "Review SIMEX worker overtime and approval decisions.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: () => <WithSite>{(site) => <OvertimeView key={site.id} site={site} />}</WithSite>,
});

export function OvertimeView({ site }: { site: Site }) {
  const { now, isAdmin, access } = useSiteOffice();
  const queryClient = useQueryClient();
  const [month, setMonth] = useState(now.date.slice(0, 7));
  const range = monthRange(/^\d{4}-\d{2}$/.test(month) ? month : now.date.slice(0, 7));
  const to = range.to > now.date ? now.date : range.to;
  const data = useRange(site.id, range.from, to);
  const decisions = useQuery({
    queryKey: soKeys.overtime(site.id, range.from, to),
    queryFn: () => fetchOvertimeDecisions(site.id, range.from, to),
    enabled: range.from <= to,
  });
  const policy = resolvePolicy(site.policy);
  const rows = useMemo(() => {
    if (!data.data) return [];
    const out = [];
    for (const d of datesBetween(range.from, to).reverse())
      for (const e of data.data.employees) {
        const s = summarize(e.id, site.id, d, data.data.days, data.data.cal, now);
        if (s.overtime > 0 || s.exceedsMax) out.push({ date: d, employee: e, s });
      }
    return out;
  }, [data.data, range.from, to, site.id, now]);
  const decided = useMemo(
    () => new Map((decisions.data ?? []).map((d) => [`${d.employee_id}|${d.work_date}`, d])),
    [decisions.data],
  );
  const decide = async (
    employeeId: string,
    date: string,
    minutes: number,
    status: "approved" | "rejected",
  ) => {
    if (!access.userId) return;
    const { error } = await supabase.from("overtime_approvals").upsert(
      {
        employee_id: employeeId,
        site_id: site.id,
        work_date: date,
        minutes,
        status,
        decided_by: access.userId,
      },
      { onConflict: "employee_id,work_date" },
    );
    if (error)
      return void toast.error("The decision was not saved.", { description: friendlyError(error) });
    await queryClient.invalidateQueries({ queryKey: soKeys.overtime(site.id, range.from, to) });
  };
  if (range.from > to) return <Empty title="That month has not started yet" />;
  if (data.isPending || decisions.isPending) return <PanelLoading />;
  if (data.isError || decisions.isError)
    return <PanelError onRetry={() => void Promise.all([data.refetch(), decisions.refetch()])} />;
  const total = rows.reduce((a, r) => a + r.s.overtime, 0);
  const approved = rows.reduce(
    (a, r) =>
      a + (decided.get(`${r.employee.id}|${r.date}`)?.status === "approved" ? r.s.overtime : 0),
    0,
  );
  return (
    <div>
      <PageTitle
        title="Overtime"
        description={
          site.department === "head_office"
            ? "Review overtime calculated from the office schedule and recorded hours."
            : policy.overtimeMethod === "after_threshold"
              ? `Overtime counts only after ${formatClockText(policy.overtimeThreshold)}. Checkout at or before ${formatClockText(policy.overtimeThreshold)} gives none.`
              : `Checkout after ${formatClockText(policy.overtimeThreshold)} counts overtime from ${formatClockText(policy.regularEnd)}.`
        }
      >
        <Field label="Month" htmlFor="ot-month">
          <input
            id="ot-month"
            type="month"
            className={`${inputClass} bg-card`}
            value={month}
            max={now.date.slice(0, 7)}
            onChange={(e) => setMonth(e.target.value)}
          />
        </Field>
      </PageTitle>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Overtime recorded" value={formatDuration(total)} />
        <Stat label="Approved" value={formatDuration(approved)} tone="good" />
        <Stat
          label="Waiting for a decision"
          value={
            rows.filter((r) => r.s.overtime > 0 && !decided.has(`${r.employee.id}|${r.date}`))
              .length
          }
          tone="warn"
        />
        <Stat
          label={`Over ${formatDuration(policy.maxDailyMinutes)} in a day`}
          value={rows.filter((r) => r.s.exceedsMax).length}
          tone="bad"
        />
      </div>
      {rows.length === 0 ? (
        <Empty title="No overtime in this month" />
      ) : (
        <ul className="grid gap-2">
          {rows.slice(0, 300).map((r) => {
            const d = decided.get(`${r.employee.id}|${r.date}`);
            return (
              <li
                key={`${r.employee.id}|${r.date}`}
                className="grid gap-2 rounded-lg border bg-card p-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">
                    {r.employee.full_name}{" "}
                    <span className="font-normal text-muted-foreground">
                      ({r.employee.employee_code})
                    </span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {r.date} ·{" "}
                    {r.s.source === "excel"
                      ? "Historical Excel import"
                      : `checked out ${formatClock(r.s.events.fo)}`}{" "}
                    · worked {formatDuration(r.s.worked)} · overtime {formatDuration(r.s.overtime)}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {r.s.exceedsMax ? <Pill tone="bad">Long day</Pill> : null}
                  {r.s.overtime > 0 ? (
                    <Pill tone={decisionTone(d?.status ?? "pending")}>
                      {d ? (d.status === "approved" ? "Approved" : "Rejected") : "Waiting"}
                    </Pill>
                  ) : null}
                  {isAdmin && r.s.overtime > 0 ? (
                    <>
                      {d?.status !== "approved" ? (
                        <Button
                          type="button"
                          className="h-10"
                          onClick={() =>
                            void decide(r.employee.id, r.date, r.s.overtime, "approved")
                          }
                        >
                          Approve
                        </Button>
                      ) : null}
                      {d?.status !== "rejected" ? (
                        <Button
                          type="button"
                          variant="outline"
                          className="h-10"
                          onClick={() =>
                            void decide(r.employee.id, r.date, r.s.overtime, "rejected")
                          }
                        >
                          Reject
                        </Button>
                      ) : null}
                    </>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {rows.length > 300 ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Showing the latest 300 of {rows.length}. Use Reports to export everything.
        </p>
      ) : null}
    </div>
  );
}
