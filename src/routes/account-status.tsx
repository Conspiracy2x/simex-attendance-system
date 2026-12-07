import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Ban, Clock, ShieldAlert, UserX } from "lucide-react";
import { useState } from "react";

import { AuthShell } from "@/components/brand/auth-shell";
import { Button } from "@/components/ui/button";
import { useSessionRedirect } from "@/hooks/use-session-redirect";
import { supabase } from "@/integrations/supabase/client";
import type { AccountStatus } from "@/lib/access";

export const Route = createFileRoute("/account-status")({
  head: () => ({
    meta: [
      { title: "Account status — SIMEX Attendance System" },
      { property: "og:title", content: "Account status — SIMEX Attendance System" },
      { property: "og:description", content: "Your SIMEX account status." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "description", content: "Your SIMEX account status." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: AccountStatusPage,
});

const COPY: Record<
  Exclude<AccountStatus, "active" | "pending_verification"> | "none",
  { title: string; body: string; Icon: typeof Clock }
> = {
  pending_approval: {
    title: "Waiting for approval",
    body: "Your email is verified. A Developer will review your request and assign your role and access. You can check again later.",
    Icon: Clock,
  },
  rejected: {
    title: "Request not approved",
    body: "Your registration request was not approved. Contact the SIMEX Developer if you believe this is a mistake.",
    Icon: UserX,
  },
  suspended: {
    title: "Account suspended",
    body: "Your account has been suspended and cannot open company information. Contact the SIMEX Developer to ask for reactivation.",
    Icon: Ban,
  },
  deactivated: {
    title: "Account deactivated",
    body: "This account is no longer active. Contact the SIMEX Developer if you need access again.",
    Icon: Ban,
  },
  none: {
    title: "Access denied",
    body: "This account has no access to the SIMEX Attendance System. Contact the SIMEX Developer for an invitation.",
    Icon: ShieldAlert,
  },
};

function AccountStatusPage() {
  const { checking, state, refresh } = useSessionRedirect("/account-status", true);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const key =
    state.status && state.status !== "active" && state.status !== "pending_verification"
      ? state.status
      : state.status === "active"
        ? "pending_approval"
        : "none";
  const { title, body, Icon } = COPY[key];

  const check = async () => {
    setBusy(true);
    await refresh();
    setBusy(false);
  };
  const signOut = async () => {
    await supabase.auth.signOut();
    await navigate({ to: "/", replace: true });
  };

  return (
    <AuthShell
      title={checking ? "Checking your account…" : title}
      {...(checking ? {} : { description: body })}
    >
      {checking ? null : (
        <div className="grid gap-4">
          <div className="flex items-center gap-3 rounded-lg border bg-card p-4">
            <Icon className="size-5 shrink-0 text-warning" aria-hidden="true" />
            <div className="min-w-0 text-sm">
              <p className="truncate font-medium text-foreground">
                {state.fullName || state.email}
              </p>
              {state.fullName ? (
                <p className="truncate text-muted-foreground">{state.email}</p>
              ) : null}
            </div>
          </div>
          {key === "pending_approval" ? (
            <Button
              type="button"
              disabled={busy}
              onClick={() => void check()}
              className="h-12 w-full"
            >
              {busy ? "Checking…" : "Check again"}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            onClick={() => void signOut()}
            className="h-12 w-full"
          >
            Sign out
          </Button>
        </div>
      )}
    </AuthShell>
  );
}
