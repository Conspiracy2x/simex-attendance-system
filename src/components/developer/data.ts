import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { highestRole, type AccountStatus, type AppRole } from "@/lib/access";

export interface AccountRow {
  userId: string;
  fullName: string;
  email: string;
  mobile: string;
  registeredAt: string;
  status: AccountStatus;
  role: AppRole | null;
  modules: string[];
  siteIds: string[];
  lastLogin: string | null;
}

export const developerKeys = {
  accounts: ["developer", "accounts"] as const,
  invitations: ["developer", "invitations"] as const,
  activity: ["developer", "activity"] as const,
};

function unwrap<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message);
  return result.data as T;
}

export async function fetchAccounts(): Promise<AccountRow[]> {
  const [profiles, access, roles, logins] = await Promise.all([
    supabase
      .from("profiles")
      .select("id,full_name,email,mobile_number,created_at")
      .order("created_at", { ascending: false }),
    supabase.from("account_access").select("user_id,status,modules,site_ids"),
    supabase.from("user_roles").select("user_id,role"),
    supabase
      .from("login_activity")
      .select("user_id,created_at")
      .order("created_at", { ascending: false })
      .limit(500),
  ]);
  const accessBy = new Map(unwrap(access).map((a) => [a.user_id, a]));
  const rolesBy = new Map<string, string[]>();
  for (const r of unwrap(roles))
    rolesBy.set(r.user_id, [...(rolesBy.get(r.user_id) ?? []), r.role]);
  const lastLogin = new Map<string, string>();
  for (const l of unwrap(logins))
    if (!lastLogin.has(l.user_id)) lastLogin.set(l.user_id, l.created_at);
  return unwrap(profiles).map((p) => {
    const a = accessBy.get(p.id);
    return {
      userId: p.id,
      fullName: p.full_name,
      email: p.email,
      mobile: p.mobile_number,
      registeredAt: p.created_at,
      status: a?.status ?? "pending_verification",
      role: highestRole(rolesBy.get(p.id) ?? []),
      modules: a?.modules ?? [],
      siteIds: a?.site_ids ?? [],
      lastLogin: lastLogin.get(p.id) ?? null,
    };
  });
}

export async function fetchInvitations(): Promise<Tables<"invitations">[]> {
  return unwrap(
    await supabase
      .from("invitations")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200),
  );
}

export async function fetchActivity() {
  const [audit, logins, profiles] = await Promise.all([
    supabase.from("audit_logs").select("*").order("created_at", { ascending: false }).limit(100),
    supabase
      .from("login_activity")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100),
    supabase.from("profiles").select("id,full_name,email"),
  ]);
  const names = new Map(unwrap(profiles).map((p) => [p.id, p.full_name || p.email]));
  return { audit: unwrap(audit), logins: unwrap(logins), names };
}

export function invitationState(
  i: Tables<"invitations">,
): "Used" | "Cancelled" | "Expired" | "Open" {
  if (i.used_at) return "Used";
  if (i.revoked_at) return "Cancelled";
  if (new Date(i.expires_at).getTime() <= Date.now()) return "Expired";
  return "Open";
}
