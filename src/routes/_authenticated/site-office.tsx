import { createFileRoute, Link, Outlet, redirect, useLocation } from "@tanstack/react-router";
import {
  BarChart3,
  CalendarDays,
  Banknote,
  ClipboardCheck,
  Clock,
  FilePenLine,
  LayoutDashboard,
  ListChecks,
  MapPin,
  Menu,
  Settings,
  Users,
  UsersRound,
  Wifi,
  WifiOff,
} from "lucide-react";

import { SiteOfficeProvider, useSiteOffice } from "@/components/site-office/context";
import { useSubmitQueue } from "@/components/site-office/submit-queue";
import { Pill } from "@/components/site-office/ui";
import { WorkspaceShell } from "@/components/workspace-shell";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { siteOfficePages, type SiteOfficePage } from "@/lib/access";
import { usePayrollAccess } from "@/lib/payroll/api";

export const Route = createFileRoute("/_authenticated/site-office")({
  beforeLoad: ({ context }) => {
    if (siteOfficePages(context.access).length === 0) throw redirect({ to: "/access-denied" });
  },
  head: () => ({
    meta: [
      { title: "Site Office — SIMEX Attendance System" },
      { name: "description", content: "SIMEX site workforce and attendance management." },
      { property: "og:title", content: "Site Office — SIMEX Attendance System" },
      { property: "og:description", content: "SIMEX site workforce and attendance management." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: SiteOfficeLayout,
});

const NAV = {
  dashboard: { to: "/site-office", label: "Dashboard", icon: LayoutDashboard },
  attendance: { to: "/site-office/attendance", label: "Attendance", icon: ClipboardCheck },
  daily: { to: "/site-office/day", label: "Daily attendance", icon: ListChecks },
  sites: { to: "/site-office/sites", label: "Sites", icon: MapPin },
  employees: { to: "/site-office/employees", label: "Employees", icon: Users },
  teams: { to: "/site-office/teams", label: "Teams", icon: UsersRound },
  overtime: { to: "/site-office/overtime", label: "Overtime", icon: Clock },
  corrections: { to: "/site-office/corrections", label: "Corrections", icon: FilePenLine },
  leave: { to: "/site-office/leave", label: "Leave & Holidays", icon: CalendarDays },
  reports: { to: "/site-office/reports", label: "Reports", icon: BarChart3 },
  salary: { to: "/site-office/salary", label: "Salary & Payroll", icon: Banknote },
  settings: { to: "/site-office/settings", label: "Settings", icon: Settings },
} as const satisfies Record<
  SiteOfficePage | "salary",
  { to: string; label: string; icon: typeof Menu }
>;
const NAV_GROUPS = [
  { label: "Daily work", keys: ["dashboard", "attendance", "daily", "corrections"] },
  { label: "People", keys: ["employees", "teams", "leave"] },
  { label: "Payroll & reports", keys: ["salary", "overtime", "reports"] },
  { label: "Setup", keys: ["sites", "settings"] },
] as const;
const SHORT_LABELS = {
  dashboard: "Home",
  attendance: "Record",
  employees: "People",
  salary: "Payroll",
} as const;

function SiteOfficeLayout() {
  const { access } = Route.useRouteContext();
  return (
    <SiteOfficeProvider access={access}>
      <SiteOfficeNavigation />
    </SiteOfficeProvider>
  );
}

function SiteOfficeNavigation() {
  const { access } = useSiteOffice();
  const pathname = useLocation({ select: (location) => location.pathname.replace(/\/$/, "") });
  const payroll = usePayrollAccess();
  const pages: (SiteOfficePage | "salary")[] = siteOfficePages(access);
  if (payroll.isSuccess && payroll.data.capabilities.includes("view")) pages.push("salary");
  const itemFor = (key: keyof typeof NAV) => ({
    ...NAV[key],
    ...(key in SHORT_LABELS ? { short: SHORT_LABELS[key as keyof typeof SHORT_LABELS] } : {}),
    active: pathname === NAV[key].to,
  });
  const groups = NAV_GROUPS.map((group) => ({
    label: group.label,
    items: group.keys.filter((key) => pages.includes(key)).map(itemFor),
  }));
  const primary = (["dashboard", "attendance", "employees", "salary"] as const)
    .filter((key) => pages.includes(key))
    .map(itemFor);
  return (
    <WorkspaceShell
      department="Site Office"
      groups={groups}
      primary={primary}
      context={<SiteBar />}
    >
      <Outlet />
    </WorkspaceShell>
  );
}

function SiteBar() {
  const { sites, site, setSiteId, online } = useSiteOffice();
  const queue = useSubmitQueue();
  const pending = queue.jobs.filter((j) => j.siteId === site?.id && j.status !== "done").length;
  const usable = sites.filter((s) => s.status !== "archived");
  return (
    <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:flex-initial">
      {site ? (
        <Select value={site.id} onValueChange={setSiteId}>
          <SelectTrigger
            aria-label="Site"
            className="h-11 w-full min-w-0 bg-card sm:max-w-sm [&>span]:truncate"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {usable.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.name} ({s.code}){s.status === "inactive" ? " — inactive" : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <span className="text-sm text-muted-foreground">No site selected</span>
      )}
      <div className="flex items-center gap-2">
        <Pill tone={online ? "good" : "bad"}>
          {online ? (
            <Wifi className="size-3.5" aria-hidden="true" />
          ) : (
            <WifiOff className="size-3.5" aria-hidden="true" />
          )}
          {online ? "Online" : "Offline"}
        </Pill>
      </div>
      {pending > 0 ? (
        <Link
          to="/site-office/attendance"
          className="col-span-2 flex min-h-11 items-center gap-2 border-l-4 border-warning bg-warning/10 px-3 py-2 text-sm text-warning"
        >
          <Clock className="size-4 shrink-0" aria-hidden="true" />
          <span>
            {pending} pending · {online ? "View captures" : "Saved on this device, not recorded"}
          </span>
        </Link>
      ) : null}
    </div>
  );
}
