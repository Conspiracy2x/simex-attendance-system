import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";

import { AuthShell, FormError } from "@/components/brand/auth-shell";
import { OrDivider, ProviderButtons } from "@/components/brand/provider-buttons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSessionRedirect } from "@/hooks/use-session-redirect";
import { supabase } from "@/integrations/supabase/client";
import { friendlyAuthError } from "@/lib/session";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Sign in — SIMEX Attendance System" },
      { property: "og:title", content: "Sign in — SIMEX Attendance System" },
      {
        property: "og:description",
        content: "Secure sign-in for authorised SIMEX Bangladesh staff.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "description", content: "Secure sign-in for authorised SIMEX Bangladesh staff." },
    ],
  }),
  component: LoginPage,
});

function LoginPage() {
  useSessionRedirect("/");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (signInError) setError(friendlyAuthError(signInError));
    setBusy(false);
  };

  return (
    <AuthShell
      title="Sign in"
      description="Use your approved SIMEX account to continue."
      footer={
        <>
          Have an invitation?{" "}
          <Link
            to="/register"
            className="font-medium text-primary underline-offset-4 hover:underline"
          >
            Create your account
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="grid gap-4" noValidate>
        <div className="grid gap-2">
          <Label htmlFor="email">Email address</Label>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            inputMode="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="h-12"
          />
        </div>
        <div className="grid gap-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="password">Password</Label>
            <Link
              to="/forgot-password"
              className="text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              Forgot password?
            </Link>
          </div>
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="h-12"
          />
        </div>
        <FormError message={error} />
        <Button
          type="submit"
          disabled={busy || !email || !password}
          className="h-12 w-full text-base"
        >
          {busy ? "Signing in…" : "Sign in"}
        </Button>
      </form>
      <OrDivider />
      <ProviderButtons onError={setError} />
    </AuthShell>
  );
}
