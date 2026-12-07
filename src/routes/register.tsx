import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";

import { AuthShell, FormError } from "@/components/brand/auth-shell";
import { OrDivider, ProviderButtons } from "@/components/brand/provider-buttons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSessionRedirect } from "@/hooks/use-session-redirect";
import { supabase } from "@/integrations/supabase/client";
import { friendlyAuthError } from "@/lib/session";

export const Route = createFileRoute("/register")({
  validateSearch: (s: Record<string, unknown>): { code?: string; email?: string } => {
    const code = s["code"];
    const email = s["email"];
    return {
      ...(typeof code === "string" && code.length <= 128 ? { code } : {}),
      ...(typeof email === "string" && email.length <= 254 ? { email } : {}),
    };
  },
  head: () => ({
    meta: [
      { title: "Create account — SIMEX Attendance System" },
      { property: "og:title", content: "Create account — SIMEX Attendance System" },
      { property: "og:description", content: "Register with your SIMEX invitation." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "description", content: "Register with your SIMEX invitation." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: RegisterPage,
});

function RegisterPage() {
  useSessionRedirect("/");
  const search = Route.useSearch();
  const navigate = useNavigate();
  const [form, setForm] = useState({
    fullName: "",
    email: search.email ?? "",
    mobile: "",
    password: "",
    confirm: "",
    code: search.code ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  // An invitation link carries both values: check it straight away.
  useEffect(() => {
    if (!search.code || !search.email) return;
    void supabase
      .rpc("validate_registration", { _email: search.email, _code: search.code })
      .then(({ data, error: e }) => {
        if (!e && data === false) void navigate({ to: "/invalid-invitation", replace: true });
      });
  }, [search.code, search.email, navigate]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const email = form.email.trim().toLowerCase();
    if (form.fullName.trim().length < 2) return setError("Enter your full name.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setError("Enter a valid email address.");
    if (!/^[+0-9][0-9\s-]{6,19}$/.test(form.mobile.trim()))
      return setError("Enter a valid mobile number, for example 01712345678.");
    if (form.password.length < 8) return setError("Password must be at least 8 characters.");
    if (form.password !== form.confirm) return setError("The two passwords do not match.");
    setBusy(true);
    const check = await supabase.rpc("validate_registration", {
      _email: email,
      _code: form.code.trim(),
    });
    if (check.error) {
      setBusy(false);
      return setError(friendlyAuthError(check.error));
    }
    if (!check.data) {
      setBusy(false);
      return setError(
        "This invitation is not valid for this email address. It may have expired, been used or been cancelled.",
      );
    }
    const { data, error: signUpError } = await supabase.auth.signUp({
      email,
      password: form.password,
      options: {
        emailRedirectTo: window.location.origin,
        data: {
          full_name: form.fullName.trim(),
          mobile_number: form.mobile.trim(),
          invitation_code: form.code.trim(),
        },
      },
    });
    setBusy(false);
    if (signUpError) return setError(friendlyAuthError(signUpError));
    if (data.user && (data.user.identities?.length ?? 0) === 0)
      return setError("An account with this email already exists. Sign in instead.");
    await navigate({ to: "/verify-email", search: { email } });
  };

  return (
    <AuthShell
      title="Create your account"
      description="Registration is by invitation only. Your account is reviewed before you get access."
      footer={
        <>
          Already registered?{" "}
          <Link to="/" className="font-medium text-primary underline-offset-4 hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="grid gap-4" noValidate>
        <div className="grid gap-2">
          <Label htmlFor="fullName">Full name</Label>
          <Input
            id="fullName"
            autoComplete="name"
            maxLength={120}
            value={form.fullName}
            onChange={set("fullName")}
            className="h-12"
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="email">Email address</Label>
          <Input
            id="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            maxLength={254}
            value={form.email}
            onChange={set("email")}
            className="h-12"
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="mobile">Mobile number</Label>
          <Input
            id="mobile"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            maxLength={20}
            value={form.mobile}
            onChange={set("mobile")}
            className="h-12"
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              type="password"
              autoComplete="new-password"
              value={form.password}
              onChange={set("password")}
              className="h-12"
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="confirm">Confirm password</Label>
            <Input
              id="confirm"
              type="password"
              autoComplete="new-password"
              value={form.confirm}
              onChange={set("confirm")}
              className="h-12"
            />
          </div>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="code">Invitation code</Label>
          <Input
            id="code"
            autoComplete="off"
            maxLength={128}
            value={form.code}
            onChange={set("code")}
            className="h-12 font-mono text-sm"
          />
          <p className="text-xs text-muted-foreground">
            Paste the code from your invitation, or open the invitation link directly.
          </p>
        </div>
        <FormError message={error} />
        <Button type="submit" disabled={busy} className="h-12 w-full text-base">
          {busy ? "Creating account…" : "Create account"}
        </Button>
      </form>
      <OrDivider />
      <p className="mb-3 text-xs text-muted-foreground">
        Or continue with the account that uses your invited email address.
      </p>
      <ProviderButtons onError={setError} />
    </AuthShell>
  );
}
