import { withPayroll } from "@/integrations/supabase/payroll-database";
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
  const [search, setSearch] = useState("");
  const [entry, setEntry] = useState<{ key: string; minutes: string; reason: string }>();
  const [saving, setSaving] = useState(false);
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
        if (
          search.trim() &&
          !`${e.full_name} ${e.employee_code}`.toLowerCase().includes(search.trim().toLowerCase())
        )
          continue;
        const s = summarize(e.id, site.id, d, data.data.days, data.data.cal, now);
        if (s.overtime > 0 || s.exceedsMax || (s.manualOvertime && (s.overtimeLimit ?? 0) > 0))
          out.push({ date: d, employee: e, s });
      }
    return out;
  }, [data.data, range.from, to, site.id, now, search]);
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
  async function decideManual(
    employeeId: string,
    date: string,
    ceiling: number,
    status: "approved" | "rejected",
  ) {
    if (!entry || saving) return;
    const minutes = status === "rejected" ? 0 : Number(entry.minutes);
    if (
      !Number.isInteger(minutes) ||
      (status === "approved" && (minutes < 1 || minutes > ceiling)) ||
      entry.reason.trim().length < 5
    ) {
      return void toast.error("Enter eligible whole minutes and an approval reason.");
    }
    setSaving(true);
    try {
      const { error } = await withPayroll(supabase).rpc("decide_site_employee_overtime", {
        p_site: site.id,
        p_worker: employeeId,
        p_day: date,
        p_minutes: minutes,
        p_status: status,
        p_reason: entry.reason.trim(),
      });
      if (error) throw error;
      setEntry(undefined);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: soKeys.overtime(site.id, range.from, to) }),
        queryClient.invalidateQueries({ queryKey: ["payroll"] }),
      ]);
    } catch (error) {
      toast.error("The decision was not saved.", { description: friendlyError(error) });
    } finally {
      setSaving(false);
    }
  }
  if (range.from > to) return <Empty title="That month has not started yet" />;
  if (data.isPending || decisions.isPending) return <PanelLoading />;
  if (data.isError || decisions.isError)
    return <PanelError onRetry={() => void Promise.all([data.refetch(), decisions.refetch()])} />;
  const total = rows.reduce((a, r) => a + r.s.overtime, 0);
  const approved = rows.reduce(
    (a, r) =>
      a +
      (decided.get(`${r.employee.id}|${r.date}`)?.status === "approved"
        ? (decided.get(`${r.employee.id}|${r.date}`)?.minutes ?? 0)
        : 0),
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
      <div className="mb-3 max-w-xs">
        <Field label="Filter employees" htmlFor="ot-employee-search">
          <input
            id="ot-employee-search"
            className={inputClass}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setEntry(undefined);
            }}
          />
        </Field>
      </div>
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
            const rowKey = `${r.employee.id}|${r.date}`;
            const d = decided.get(rowKey);
            const ceiling = r.s.overtimeLimit ?? 0;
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
                  {r.s.manualOvertime && ceiling > 0 ? (
                    <>
                      <Pill tone={decisionTone(d?.status ?? "pending")}>
                        {d?.status === "approved"
                          ? `Approved ${formatDuration(d.minutes)}`
                          : d?.status === "rejected"
                            ? "Rejected"
                            : "Manual approval only"}
                      </Pill>
                      {isAdmin && entry?.key !== rowKey && (
                        <Button
                          variant="outline"
                          onClick={() =>
                            setEntry({ key: rowKey, minutes: String(d?.minutes || ""), reason: "" })
                          }
                        >
                          Record decision
                        </Button>
                      )}
                    </>
                  ) : r.s.overtime > 0 ? (
                    <Pill tone={decisionTone(d?.status ?? "pending")}>
                      {d ? (d.status === "approved" ? "Approved" : "Rejected") : "Waiting"}
                    </Pill>
                  ) : null}
                  {isAdmin && !r.s.manualOvertime && r.s.overtime > 0 ? (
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
                {entry?.key === rowKey && r.s.manualOvertime && (
                  <div className="grid gap-2 border-t pt-2 sm:col-span-2 sm:grid-cols-2">
                    <Field
                      label={`Minutes to approve (up to ${ceiling})`}
                      htmlFor="special-ot-minutes"
                    >
                      <input
                        id="special-ot-minutes"
                        className={inputClass}
                        type="number"
                        min={1}
                        max={ceiling}
                        value={entry.minutes}
                        onChange={(event) => setEntry({ ...entry, minutes: event.target.value })}
                      />
                    </Field>
                    <Field label="Reason" htmlFor="special-ot-reason">
                      <input
                        id="special-ot-reason"
                        className={inputClass}
                        maxLength={500}
                        value={entry.reason}
                        onChange={(event) => setEntry({ ...entry, reason: event.target.value })}
                      />
                    </Field>
                    <div className="flex flex-wrap gap-2 sm:col-span-2">
                      <Button
                        disabled={saving}
                        onClick={() =>
                          void decideManual(r.employee.id, r.date, ceiling, "approved")
                        }
                      >
                        Approve
                      </Button>
                      <Button
                        variant="outline"
                        disabled={saving}
                        onClick={() =>
                          void decideManual(r.employee.id, r.date, ceiling, "rejected")
                        }
                      >
                        Reject
                      </Button>
                      <Button variant="ghost" disabled={saving} onClick={() => setEntry(undefined)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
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
