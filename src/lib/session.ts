import { supabase } from "@/integrations/supabase/client";
import { SIGNED_OUT, highestRole, type AccessState } from "./access";

/** Reads the signed-in person's own approval status, role and modules. */
export async function loadAccessState(): Promise<AccessState> {
  const { data } = await supabase.auth.getSession();
  const session = data.session;
  if (!session) return SIGNED_OUT;
  const uid = session.user.id;
  const [access, roles, profile] = await Promise.all([
    supabase.from("account_access").select("status,modules").eq("user_id", uid).maybeSingle(),
    supabase.from("user_roles").select("role").eq("user_id", uid),
    supabase.from("profiles").select("full_name").eq("id", uid).maybeSingle(),
  ]);
  if (access.error) throw access.error;
  if (roles.error) throw roles.error;
  return {
    signedIn: true,
    userId: uid,
    email: session.user.email ?? null,
    fullName: profile.data?.full_name || null,
    status: access.data?.status ?? null,
    role: highestRole((roles.data ?? []).map((r) => r.role)),
    modules: access.data?.modules ?? [],
  };
}

/** Records a sign-in once per browser tab session. */
export function recordLoginOnce(userId: string) {
  const key = "simex-login-recorded";
  try {
    if (sessionStorage.getItem(key) === userId) return;
    sessionStorage.setItem(key, userId);
  } catch {
    /* storage unavailable: still record */
  }
  void supabase.rpc("record_login").then(() => undefined);
}

export function friendlyAuthError(error: unknown): string {
  const msg = (error instanceof Error ? error.message : String(error ?? "")).toLowerCase();
  if (msg.includes("invalid login"))
    return "Email or password is incorrect. Check both and try again.";
  if (msg.includes("not confirmed"))
    return "Your email is not verified yet. Open the link we emailed you, then sign in.";
  if (msg.includes("already registered"))
    return "An account with this email already exists. Sign in instead.";
  if (msg.includes("invitation") || msg.includes("database error"))
    return "A valid invitation for this email address is required. Ask the Developer for a new invitation.";
  if (msg.includes("rate limit") || msg.includes("too many") || msg.includes("security purposes"))
    return "Too many attempts. Wait a few minutes and try again.";
  if (msg.includes("password")) return "Choose a stronger password of at least 8 characters.";
  return "Something went wrong. Check your internet connection and try again.";
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  return new Date(value)
    .toLocaleString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZone: "Asia/Dhaka",
    })
    .replace(/\b(am|pm)\b/, (m) => m.toUpperCase());
}
