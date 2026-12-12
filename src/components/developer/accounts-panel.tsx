import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import {
  ALL_MODULES,
  MODULE_LABELS,
  ROLE_LABELS,
  STATUS_LABELS,
  type AccountStatus,
  type AppRole,
} from "@/lib/access";
import { formatDateTime } from "@/lib/session";
import { fetchSites, soKeys } from "@/lib/site-office";
import { developerKeys, fetchAccounts, type AccountRow } from "./data";
import { LocationPermissions } from "./location-permissions";
import { PanelEmpty, PanelError, PanelLoading } from "./panel-states";

type Decision = Extract<AccountStatus, "active" | "rejected" | "suspended" | "deactivated">;
const DECISION_VERB: Record<Decision, string> = {
  active: "approve",
  rejected: "reject",
  suspended: "suspend",
  deactivated: "deactivate",
};

export function AccountsPanel({
  currentUserId,
  onlyPending = false,
}: {
  currentUserId: string | null;
  onlyPending?: boolean;
}) {
  const query = useQuery({ queryKey: developerKeys.accounts, queryFn: fetchAccounts });
  const [editing, setEditing] = useState<AccountRow | null>(null);

  if (query.isPending) return <PanelLoading />;
  if (query.isError) return <PanelError onRetry={() => void query.refetch()} />;
  const rows = query.data.filter((r) => (onlyPending ? r.status === "pending_approval" : true));
  if (rows.length === 0)
    return (
      <PanelEmpty>
        {onlyPending ? "No accounts are waiting for approval." : "No accounts yet."}
      </PanelEmpty>
    );

  return (
    <>
      <ul className="grid gap-3">
        {rows.map((row) => (
          <li
            key={row.userId}
            className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
          >
            <div className="min-w-0">
              <p className="truncate font-medium text-foreground">{row.fullName || row.email}</p>
              <p className="truncate text-sm text-muted-foreground">
                {row.email}
                {row.mobile ? ` · ${row.mobile}` : ""}
              </p>
              <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
                <span className="font-medium text-foreground">{STATUS_LABELS[row.status]}</span>
                {row.role ? ` · ${ROLE_LABELS[row.role]}` : ""} · Registered{" "}
                {formatDateTime(row.registeredAt)}
                {onlyPending ? "" : ` · Last sign-in ${formatDateTime(row.lastLogin)}`}
              </p>
            </div>
            {row.userId === currentUserId ? (
              <span className="text-xs text-muted-foreground">Your account</span>
            ) : row.status === "pending_verification" ? (
              <span className="text-xs text-muted-foreground">Waiting for email verification</span>
            ) : (
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditing(row)}
                className="h-11"
              >
                {row.status === "pending_approval" ? "Review" : "Manage"}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {editing ? (
        <AccountDialog key={editing.userId} row={editing} onClose={() => setEditing(null)} />
      ) : null}
    </>
  );
}

function AccountDialog({ row, onClose }: { row: AccountRow; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [role, setRole] = useState<AppRole>(row.role ?? "manager");
  const [modules, setModules] = useState<string[]>(row.role ? row.modules : ["site_office"]);
  const [siteIds, setSiteIds] = useState<string[]>(row.siteIds);
  const sites = useQuery({ queryKey: soKeys.sites, queryFn: fetchSites });
  const [confirm, setConfirm] = useState<Decision | null>(null);
  const [busy, setBusy] = useState(false);
  const allModules = role === "developer";

  const apply = async (status: Decision) => {
    setBusy(true);
    const { error } = await supabase.rpc("manage_account", {
      _user_id: row.userId,
      _status: status,
      _role: role,
      _modules: allModules ? [...ALL_MODULES] : modules,
      _site_ids: role === "manager" ? siteIds : [],
    });
    setBusy(false);
    setConfirm(null);
    if (error) {
      toast.error("The change was not saved.", { description: error.message });
      return;
    }
    toast.success(`${row.fullName || row.email}: ${STATUS_LABELS[status].toLowerCase()}.`);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: developerKeys.accounts }),
      queryClient.invalidateQueries({ queryKey: developerKeys.activity }),
      queryClient.invalidateQueries({ queryKey: ["developer", "location-grants"] }),
      queryClient.invalidateQueries({ queryKey: soKeys.all }),
    ]);
    onClose();
  };

  const isActive = row.status === "active";
  return (
    <>
      <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{row.fullName || row.email}</DialogTitle>
            <DialogDescription>
              {row.email} · {STATUS_LABELS[row.status]}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-5">
            <div className="grid gap-2">
              <Label htmlFor="role">Role</Label>
              <Select value={role} onValueChange={(v) => setRole(v as AppRole)}>
                <SelectTrigger id="role" className="h-11">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(["manager", "admin", "developer"] as const).map((r) => (
                    <SelectItem key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <fieldset className="grid gap-3">
              <legend className="mb-2 text-sm font-medium">Departments</legend>
              {ALL_MODULES.map((m) => (
                <label
                  key={m}
                  className="flex min-h-11 items-center gap-3 rounded-md border px-3 text-sm"
                >
                  <Checkbox
                    checked={allModules || modules.includes(m)}
                    disabled={allModules}
                    onCheckedChange={(checked) =>
                      setModules((cur) =>
                        checked === true ? [...new Set([...cur, m])] : cur.filter((x) => x !== m),
                      )
                    }
                  />
                  {MODULE_LABELS[m]}
                </label>
              ))}
              {allModules ? (
                <p className="text-xs text-muted-foreground">
                  {ROLE_LABELS[role]} accounts can open every module.
                </p>
              ) : null}
            </fieldset>
            {role === "manager" && modules.includes("site_office") ? (
              <fieldset className="grid gap-3">
                <legend className="mb-2 text-sm font-medium">Site Office assignments</legend>
                {(sites.data ?? []).filter(
                  (s) =>
                    s.status !== "archived" && (s.department ?? "site_office") === "site_office",
                ).length === 0 ? (
                  <p className="text-xs leading-5 text-muted-foreground">
                    No sites exist yet. Create one in Site Office, then assign it here.
                  </p>
                ) : (
                  (sites.data ?? [])
                    .filter(
                      (s) =>
                        s.status !== "archived" &&
                        (s.department ?? "site_office") === "site_office",
                    )
                    .map((s) => (
                      <label
                        key={s.id}
                        className="flex min-h-11 items-center gap-3 rounded-md border px-3 text-sm"
                      >
                        <Checkbox
                          checked={siteIds.includes(s.id)}
                          onCheckedChange={(checked) =>
                            setSiteIds((cur) =>
                              checked === true
                                ? [...new Set([...cur, s.id])]
                                : cur.filter((x) => x !== s.id),
                            )
                          }
                        />
                        <span className="min-w-0 truncate">{s.name}</span>
                      </label>
                    ))
                )}
              </fieldset>
            ) : (
              <p className="text-sm text-muted-foreground">
                {role === "admin"
                  ? "Admins can open every work location in their assigned departments."
                  : role === "developer"
                    ? "Developers have access to every department, work location and feature."
                    : "Site assignments are only needed for Managers working in Site Office."}
              </p>
            )}
            {row.role && role === row.role && (
              <LocationPermissions row={row} sites={sites.data ?? []} />
            )}
          </div>
          <DialogFooter className="gap-2 sm:flex-wrap sm:justify-start">
            <Button
              type="button"
              disabled={busy}
              onClick={() => void apply("active")}
              className="h-11"
            >
              {isActive
                ? "Save changes"
                : row.status === "pending_approval"
                  ? "Approve"
                  : "Reactivate"}
            </Button>
            {row.status === "pending_approval" ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setConfirm("rejected")}
                className="h-11"
              >
                Reject
              </Button>
            ) : null}
            {isActive ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setConfirm("suspended")}
                  className="h-11"
                >
                  Suspend
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setConfirm("deactivated")}
                  className="h-11"
                >
                  Deactivate
                </Button>
              </>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open) => (open ? undefined : setConfirm(null))}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm
                ? `${DECISION_VERB[confirm][0]?.toUpperCase()}${DECISION_VERB[confirm].slice(1)} this account?`
                : ""}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {row.fullName || row.email} will lose access to company information straight away. You
              can reactivate the account later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={() => (confirm ? void apply(confirm) : undefined)}
            >
              Confirm
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
