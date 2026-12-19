import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { withPayroll } from "@/integrations/supabase/payroll-database";
import type { Json } from "@/integrations/supabase/types";
import { dhakaNow } from "@/lib/attendance-rules";
import {
  FIXED_DAY,
  FIXED_OVERNIGHT,
  WORK_METHOD,
  type EmployeeWorkPolicy,
  type FixedSchedule,
  type WorkPolicyVersion,
} from "@/lib/employee-work-policy";
import { friendlyError, soKeys } from "@/lib/site-office";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, inputClass } from "./ui";
import { TimeField } from "./time-field";

const labels = {
  start: "Start",
  breakStart: "Break starts",
  breakEnd: "Break ends",
  end: "End",
} as const;

export function EmployeeWorkSettings({
  site,
  people,
  onClose,
}: {
  site: string;
  people: readonly { id: string; full_name: string }[];
  onClose: () => void;
}) {
  const today = dhakaNow().date;
  const [effective, setEffective] = useState(today);
  const [draft, setDraft] = useState<EmployeeWorkPolicy>();
  const [busy, setBusy] = useState(false);
  const cache = useQueryClient();
  const existing = useQuery({
    queryKey: ["site-office", "employee-work-settings", site, effective],
    enabled: !!effective && people.length === 1,
    queryFn: async () => {
      const { data, error } = await withPayroll(supabase).rpc("site_employee_work_policies", {
        p_site: site,
        p_from: effective,
        p_to: effective,
      });
      if (error) throw error;
      return (data as unknown as WorkPolicyVersion[]).find(
        ({ employeeId }) => employeeId === people[0]?.id,
      );
    },
  });
  const policy = draft ?? existing.data?.policy ?? { method: "standard", overtime: "automatic" };
  const canSave =
    !!effective &&
    people.length > 0 &&
    people.length <= 200 &&
    !busy &&
    (people.length > 1 || existing.isSuccess) &&
    (policy.method !== "fixed" || !!policy.day || !!policy.night);
  async function save() {
    if (!canSave) return;
    setBusy(true);
    try {
      const { error } = await withPayroll(supabase).rpc("save_employee_work_policy", {
        p_site: site,
        p_employees: people.map(({ id }) => id),
        p_effective: effective,
        p_policy: policy as unknown as Json,
      });
      if (error) throw error;
      toast.success("Working arrangements saved.");
      await Promise.all([
        cache.invalidateQueries({ queryKey: soKeys.all }),
        cache.invalidateQueries({ queryKey: ["payroll"] }),
      ]);
      onClose();
    } catch (error) {
      toast.error("Working arrangements were not saved.", { description: friendlyError(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Working arrangements</DialogTitle>
          <DialogDescription>
            {people.length === 1 ? people[0]?.full_name : `${people.length} selected employees`}.
            Applies from the selected work date at this site. Salary structures are kept.
          </DialogDescription>
        </DialogHeader>
        <fieldset
          className="grid gap-3"
          disabled={busy || (people.length === 1 && !existing.isSuccess)}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Effective work date" htmlFor="work-effective">
              <input
                id="work-effective"
                type="date"
                className={inputClass}
                value={effective}
                onChange={(event) => {
                  if (event.target.value) {
                    setEffective(event.target.value);
                    setDraft(undefined);
                  }
                }}
              />
            </Field>
            <Field label="Working hours" htmlFor="work-method">
              <select
                id="work-method"
                className={inputClass}
                value={policy.method}
                onChange={(event) => {
                  const method = event.target.value as EmployeeWorkPolicy["method"];
                  setDraft(
                    method === "fixed_pay"
                      ? { ...policy, method, overtime: "manual" }
                      : method === "fixed"
                        ? { ...policy, method }
                        : { method, overtime: policy.overtime },
                  );
                }}
              >
                {Object.entries(WORK_METHOD).map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {policy.method === "fixed_pay" && (
            <p className="text-sm text-muted-foreground">
              A full present day counts as 8 payable hours and a half day as 4. Actual punches are
              kept. Overtime requires approval. Use a monthly salary structure for these employees.
            </p>
          )}
          <Field label="Overtime" htmlFor="work-overtime">
            <select
              id="work-overtime"
              disabled={policy.method === "fixed_pay"}
              className={inputClass}
              value={policy.overtime}
              onChange={(event) =>
                setDraft({
                  ...policy,
                  overtime: event.target.value as EmployeeWorkPolicy["overtime"],
                })
              }
            >
              <option value="automatic">Automatic Overtime</option>
              <option value="manual">Manually Approved Overtime Only</option>
            </select>
          </Field>
          {(policy.method === "fixed" || policy.method === "fixed_pay") &&
            (["day", "night"] as const).map((shift) => {
              const schedule = policy[shift];
              const setSchedule = (value: FixedSchedule) => setDraft({ ...policy, [shift]: value });
              return (
                <div className="grid gap-2 rounded border p-3" key={shift}>
                  <label className="flex gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={!!schedule}
                      onChange={(event) => {
                        if (event.target.checked)
                          setSchedule(shift === "day" ? FIXED_DAY : FIXED_OVERNIGHT);
                        else {
                          const next = { ...policy };
                          delete next[shift];
                          setDraft(next);
                        }
                      }}
                    />
                    Set fixed {shift === "day" ? "Day" : "Night"} Shift hours
                  </label>
                  {schedule && (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        {(Object.keys(labels) as (keyof typeof labels)[]).map((field) => (
                          <Field
                            label={labels[field]}
                            htmlFor={`work-${shift}-${field}`}
                            key={field}
                          >
                            <TimeField
                              id={`work-${shift}-${field}`}
                              label={labels[field]}
                              value={schedule[field]}
                              onChange={(value) => setSchedule({ ...schedule, [field]: value })}
                            />
                          </Field>
                        ))}
                      </div>
                      <label className="flex gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={schedule.paid}
                          onChange={(event) =>
                            setSchedule({ ...schedule, paid: event.target.checked })
                          }
                        />
                        Paid break
                      </label>
                    </>
                  )}
                </div>
              );
            })}
        </fieldset>
        {existing.isError && (
          <p role="alert" className="text-sm">
            Could not load working arrangements.
          </p>
        )}
        {people.length > 200 && (
          <p role="status" className="text-sm">
            Select up to 200 employees at a time.
          </p>
        )}
        <Button disabled={!canSave} onClick={() => void save()}>
          {busy ? "Saving…" : "Save arrangements"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
