import { createFileRoute, Link } from "@tanstack/react-router";
import { MailCheck } from "lucide-react";
import { useState } from "react";

import { AuthShell, FormError } from "@/components/brand/auth-shell";
import { Button } from "@/components/ui/button";
import { useSessionRedirect } from "@/hooks/use-session-redirect";
import { supabase } from "@/integrations/supabase/client";
import { friendlyAuthError } from "@/lib/session";

export const Route = createFileRoute("/verify-email")({
  validateSearch: (s: Record<string, unknown>): { email?: string } => {
    const email = s["email"];
    return typeof email === "string" && email.length <= 254 ? { email } : {};
  },
  head: () => ({
    meta: [
      { title: "Verify your email — SIMEX Attendance System" },
      { property: "og:title", content: "Verify your email — SIMEX Attendance System" },
      {
        property: "og:description",
        content: "Confirm your email address to continue registration.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "description", content: "Confirm your email address to continue registration." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: VerifyEmailPage,
});

function VerifyEmailPage() {
  const { state } = useSessionRedirect("/verify-email");
  const search = Route.useSearch();
  const email = search.email ?? state.email ?? "";
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  const resend = async () => {
    setError(null);
    setBusy(true);
    const { error: e } = await supabase.auth.resend({
      type: "signup",
      email,
      options: { emailRedirectTo: window.location.origin },
    });
    setBusy(false);
    if (e) setError(friendlyAuthError(e));
    else setSent(true);
  };

  return (
    <AuthShell
      title="Verify your email"
      description={
        email
          ? `We sent a verification link to ${email}. Open it on this device to continue.`
          : "Open the verification link we emailed you to continue."
      }
      footer={
        <Link to="/" className="font-medium text-primary underline-offset-4 hover:underline">
          Back to sign in
        </Link>
      }
    >
      <div className="grid gap-4">
        <div className="flex items-start gap-3 rounded-lg border bg-card p-4 text-sm leading-6 text-muted-foreground">
          <MailCheck className="mt-0.5 size-5 shrink-0 text-info" aria-hidden="true" />
          <p>
            After verification your account waits for approval. Verifying alone does not give access
            to company information.
          </p>
        </div>
        <FormError message={error} />
        {sent ? (
          <p role="status" className="text-sm font-medium text-success">
            A new verification email is on its way.
          </p>
        ) : null}
        {email ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void resend()}
            className="h-12 w-full"
          >
            {busy ? "Sending…" : "Send the email again"}
          </Button>
        ) : null}
      </div>
    </AuthShell>
  );
}
