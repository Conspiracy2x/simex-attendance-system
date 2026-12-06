import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { formatDateTime } from "@/lib/session";
import { developerKeys, fetchInvitations, invitationState } from "./data";
import { PanelEmpty, PanelError, PanelLoading } from "./panel-states";

export function InvitationsPanel() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: developerKeys.invitations, queryFn: fetchInvitations });
  const [email, setEmail] = useState("");
  const [days, setDays] = useState("7");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ email: string; code: string } | null>(null);

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: developerKeys.invitations }),
      queryClient.invalidateQueries({ queryKey: developerKeys.activity }),
    ]);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const target = email.trim().toLowerCase();
    const validDays = Math.min(30, Math.max(1, Number.parseInt(days, 10) || 7));
    setBusy(true);
    const { data, error } = await supabase.rpc("create_invitation", {
      _email: target,
      _days: validDays,
    });
    setBusy(false);
    if (error || !data) {
      toast.error("The invitation was not created.", {
        description: error?.message ?? "Try again.",
      });
      return;
    }
    setCreated({ email: target, code: data });
    setEmail("");
    await refresh();
  };

  const revoke = async (id: string) => {
    const { error } = await supabase.rpc("revoke_invitation", { _id: id });
    if (error) toast.error("The invitation was not cancelled.", { description: error.message });
    else toast.success("Invitation cancelled.");
    await refresh();
  };

  const link = created
    ? `${window.location.origin}/register?code=${encodeURIComponent(created.code)}&email=${encodeURIComponent(created.email)}`
    : "";
  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied.`);
    } catch {
      toast.error("Copy did not work. Select the text and copy it manually.");
    }
  };

  return (
    <div className="grid gap-5">
      <form
        onSubmit={create}
        className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_8rem_auto] sm:items-end"
      >
        <div className="grid gap-2">
          <Label htmlFor="invite-email">Invite by email</Label>
          <Input
            id="invite-email"
            type="email"
            inputMode="email"
            required
            maxLength={254}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="h-11"
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="invite-days">Valid for (days)</Label>
          <Input
            id="invite-days"
            type="number"
            min={1}
            max={30}
            value={days}
            onChange={(e) => setDays(e.target.value)}
            className="h-11 tabular-nums"
          />
        </div>
        <Button type="submit" disabled={busy || !email} className="h-11">
          {busy ? "Creating…" : "Create invitation"}
        </Button>
      </form>

      {query.isPending ? (
        <PanelLoading />
      ) : query.isError ? (
        <PanelError onRetry={() => void query.refetch()} />
      ) : query.data.length === 0 ? (
        <PanelEmpty>No invitations have been created yet.</PanelEmpty>
      ) : (
        <ul className="grid gap-3">
          {query.data.map((inv) => {
            const state = invitationState(inv);
            return (
              <li
                key={inv.id}
                className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">{inv.recipient_email}</p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    <span className="font-medium text-foreground">{state}</span> · Created{" "}
                    {formatDateTime(inv.created_at)} · Expires {formatDateTime(inv.expires_at)}
                  </p>
                </div>
                {state === "Open" ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void revoke(inv.id)}
                    className="h-11"
                  >
                    Cancel invitation
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <Dialog
        open={created !== null}
        onOpenChange={(open) => (open ? undefined : setCreated(null))}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Invitation ready</DialogTitle>
            <DialogDescription>
              Send this link to {created?.email}. It works once and is shown only now, so copy it
              before closing.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="invite-link">Invitation link</Label>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                <Input
                  id="invite-link"
                  readOnly
                  value={link}
                  className="h-11 text-xs"
                  onFocus={(e) => e.target.select()}
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void copy(link, "Link")}
                  className="h-11 gap-2"
                >
                  <Copy className="size-4" aria-hidden="true" />
                  Copy
                </Button>
              </div>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="invite-code">Invitation code</Label>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                <Input
                  id="invite-code"
                  readOnly
                  value={created?.code ?? ""}
                  className="h-11 font-mono text-xs"
                  onFocus={(e) => e.target.select()}
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void copy(created?.code ?? "", "Code")}
                  className="h-11 gap-2"
                >
                  <Copy className="size-4" aria-hidden="true" />
                  Copy
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
