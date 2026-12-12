// Pure access rules shared by route guards and screens. The database enforces the same
// rules (has_role + row-level security); these only decide which screen to show.
export type AccountStatus =
  "pending_verification" | "pending_approval" | "active" | "rejected" | "suspended" | "deactivated";
export type AppRole = "developer" | "admin" | "manager";
export type ModuleId = "head_office" | "site_office" | "factory";

export const ALL_MODULES: readonly ModuleId[] = ["head_office", "site_office", "factory"];

export interface AccessState {
  signedIn: boolean;
  userId: string | null;
  email: string | null;
  fullName: string | null;
  status: AccountStatus | null;
  role: AppRole | null;
  modules: string[];
  accessRevision?: string;
}

export const SIGNED_OUT: AccessState = {
  signedIn: false,
  userId: null,
  email: null,
  fullName: null,
  status: null,
  role: null,
  modules: [],
};

export type Destination = "/" | "/verify-email" | "/account-status" | "/modules";

/** Where a person belongs. Only an approved (active) account with a role reaches the app. */
export function destinationFor(state: AccessState): Destination {
  if (!state.signedIn) return "/";
  if (state.status === "pending_verification") return "/verify-email";
  if (state.status === "active" && state.role !== null) return "/modules";
  return "/account-status";
}

/** Developers have all departments; other roles need explicit assignments. */
export function visibleModules(state: AccessState): ModuleId[] {
  if (state.status !== "active" || state.role === null) return [];
  if (state.role === "developer") return [...ALL_MODULES];
  return ALL_MODULES.filter((m) => state.modules.includes(m));
}

export function canOpenDeveloperPanel(state: AccessState): boolean {
  return state.status === "active" && state.role === "developer";
}

/** Developers and Admins manage sites, rules, holidays and approvals; Managers record and request. */
export function canAdministerSites(state: AccessState): boolean {
  return state.status === "active" && (state.role === "developer" || state.role === "admin");
}

export type SiteOfficePage =
  | "dashboard"
  | "attendance"
  | "daily"
  | "sites"
  | "employees"
  | "teams"
  | "overtime"
  | "corrections"
  | "leave"
  | "reports"
  | "settings";
export const SITE_OFFICE_PAGES: readonly SiteOfficePage[] = [
  "dashboard",
  "attendance",
  "daily",
  "sites",
  "employees",
  "teams",
  "overtime",
  "corrections",
  "leave",
  "reports",
  "settings",
];
/** Site Office pages a person may open. Settings (attendance rules) is for Developers and Admins only. */
export function siteOfficePages(state: AccessState): SiteOfficePage[] {
  if (!visibleModules(state).includes("site_office")) return [];
  return SITE_OFFICE_PAGES.filter((p) => p !== "settings" || canAdministerSites(state));
}

export function highestRole(roles: readonly string[]): AppRole | null {
  for (const r of ["developer", "admin", "manager"] as const) if (roles.includes(r)) return r;
  return null;
}

export const STATUS_LABELS: Record<AccountStatus, string> = {
  pending_verification: "Pending verification",
  pending_approval: "Pending approval",
  active: "Active",
  rejected: "Rejected",
  suspended: "Suspended",
  deactivated: "Deactivated",
};
export const ROLE_LABELS: Record<AppRole, string> = {
  developer: "Developer",
  admin: "Admin",
  manager: "Manager",
};
export const MODULE_LABELS: Record<ModuleId, string> = {
  head_office: "Head Office",
  site_office: "Site Office",
  factory: "Factory",
};

/** A role, department, or work location assignment change expires browser data scoped to it. */
export function accessFingerprint(state: AccessState) {
  return JSON.stringify([
    state.userId,
    state.status,
    state.role,
    [...state.modules].sort(),
    state.accessRevision,
  ]);
}
