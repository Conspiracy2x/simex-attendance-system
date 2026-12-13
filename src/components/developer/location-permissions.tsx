import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { supabase } from "@/integrations/supabase/client";
import { withPayroll } from "@/integrations/supabase/payroll-database";
import { CAPABILITIES, type Capability } from "@/lib/payroll/api";
import { friendlyError, type Site } from "@/lib/site-office";
import type { AccountRow } from "./data";
import { PanelError, PanelLoading } from "./panel-states";

const LABELS: Record<Capability, string> = {
  view: "View payroll",
  structures: "Edit salary structures",
  policies: "Edit payroll policies",
  import: "Import salary data",
  advances: "Record advances",
  adjustments: "Manage adjustments",
  generate: "Calculate payroll",
  approve: "Approve payroll",
  payments: "Record salary payments",
  reports: "View payroll reports",
  export: "Export payroll reports",
};

type GrantState = { workLocationAccess: boolean; payroll: Capability[]; payment: boolean };

export function LocationPermissions({ row, sites }: { row: AccountRow; sites: Site[] }) {
  const [site, setSite] = useState("");
  if (row.role === "developer") {
    return (
      <p className="text-sm text-muted-foreground">
        Active, verified Developers automatically have Manual Attendance, payroll and employee
        payment access.
      </p>
    );
  }
  return (
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer font-medium">Work location permissions</summary>
      <div className="mt-3 grid gap-3">
        <p className="text-sm text-muted-foreground">
          These permissions are separate and apply at one work location. Save account access changes
          first.
        </p>
        <label className="grid gap-1.5 text-sm">
          Work location
          <select
            className="min-h-11 rounded-md border bg-background px-3"
            value={site}
            onChange={(event) => setSite(event.target.value)}
          >
            <option value="">Select a work location</option>
            {sites.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        {site && (
          <div key={site} className="grid gap-3">
            <ManualAttendanceGrant site={site} userId={row.userId} />
            <LocationGrantForm site={site} userId={row.userId} />
          </div>
        )}
      </div>
    </details>
  );
}

function ManualAttendanceGrant({ site, userId }: { site: string; userId: string }) {
  const cache = useQueryClient();
  const key = ["developer", "manual-attendance-grant", site, userId];
  async function readOrSave(enabled?: boolean) {
    const { data, error } = await withPayroll(supabase).rpc("manual_attendance_permission", {
      p_site: site,
      p_user: userId,
      ...(enabled === undefined ? {} : { p_enabled: enabled }),
    });
    if (error) throw error;
    return data as { enabled: boolean; eligible: boolean };
  }
  const grant = useQuery({ queryKey: key, queryFn: () => readOrSave(), retry: false });
  const save = useMutation({
    mutationFn: (enabled: boolean) => readOrSave(enabled),
    onSuccess: async (data) => {
      cache.setQueryData(key, data);
      await cache.invalidateQueries({ queryKey: ["manual-attendance-access"] });
      toast.success(data.enabled ? "Manual Attendance granted." : "Manual Attendance revoked.");
    },
    onError: (error) =>
      toast.error("Permission was not saved.", { description: friendlyError(error) }),
  });
  return (
    <section className="grid gap-2 rounded-md border p-3">
      <h3 className="text-sm font-semibold">Manual Attendance</h3>
      <p className="text-sm text-muted-foreground">
        Allow this account to review and record manual attendance at this location.
      </p>
      {grant.isPending ? (
        <PanelLoading />
      ) : grant.isError ? (
        <PanelError onRetry={() => void grant.refetch()} />
      ) : (
        <>
          {!grant.data.eligible && (
            <p className="text-sm">
              Activate and verify the account and give it access to this location before granting
              permission.
            </p>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="w-fit"
            disabled={save.isPending || (!grant.data.enabled && !grant.data.eligible)}
            onClick={() => save.mutate(!grant.data.enabled)}
          >
            {grant.data.enabled ? "Revoke Manual Attendance" : "Grant Manual Attendance"}
          </Button>
        </>
      )}
    </section>
  );
}

function LocationGrantForm({ site, userId }: { site: string; userId: string }) {
  const cache = useQueryClient();
  const queryKey = ["developer", "location-grants", site, userId];
  const grants = useQuery({
    queryKey,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("manage_work_location_permissions", {
        p_site: site,
        p_user: userId,
      });
      if (error) throw error;
      return data as GrantState;
    },
  });
  const [payroll, setPayroll] = useState<Capability[] | null>(null);
  const [payment, setPayment] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  if (grants.isPending) return <PanelLoading />;
  if (grants.isError) return <PanelError onRetry={() => void grants.refetch()} />;
  const selected = payroll ?? grants.data.payroll;
  const enabled = payment ?? grants.data.payment;
  const hasView = selected.includes("view");

  async function save() {
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc("manage_work_location_permissions", {
        p_site: site,
        p_user: userId,
        ...(payroll === null ? {} : { p_payroll: payroll }),
        ...(payment === null ? {} : { p_payment: payment }),
      });
      if (error) throw error;
      cache.setQueryData(queryKey, data as GrantState);
      setPayroll(null);
      setPayment(null);
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["employee-payment"] }),
        cache.invalidateQueries({ queryKey: ["payroll"] }),
      ]);
      toast.success("Work location permissions saved.");
    } catch (error) {
      toast.error("Permissions were not saved.", { description: friendlyError(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-3">
      {!grants.data.workLocationAccess && (
        <p className="text-sm text-muted-foreground">
          This account cannot open this location. You can remove existing grants here.
        </p>
      )}
      <fieldset className="grid gap-1.5">
        <legend className="mb-2 font-medium">Salary and payroll</legend>
        {CAPABILITIES.map((capability) => (
          <label key={capability} className="flex min-h-10 items-center gap-2 text-sm">
            <Checkbox
              checked={selected.includes(capability)}
              disabled={
                busy ||
                (capability !== "view" && !hasView) ||
                (!grants.data.workLocationAccess && !selected.includes(capability))
              }
              onCheckedChange={(checked) =>
                setPayroll(
                  checked === true
                    ? [...new Set([...selected, capability])]
                    : capability === "view"
                      ? []
                      : selected.filter((item) => item !== capability),
                )
              }
            />
            {LABELS[capability]}
          </label>
        ))}
      </fieldset>
      <label className="flex min-h-11 items-center gap-2 border-t pt-2 text-sm font-medium">
        <Checkbox
          checked={enabled}
          disabled={busy || (!enabled && !grants.data.workLocationAccess)}
          onCheckedChange={(value) => setPayment(value === true)}
        />
        View and edit bank / bKash information
      </label>
      <p className="text-xs text-muted-foreground">
        Downloading bank or bKash information also requires Export payroll reports.
      </p>
      <Button
        type="button"
        variant="outline"
        className="justify-self-start"
        disabled={busy || (payroll === null && payment === null)}
        onClick={() => void save()}
      >
        Save location permissions
      </Button>
    </div>
  );
}
