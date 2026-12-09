import { createFileRoute, Link, Outlet, redirect } from "@tanstack/react-router";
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
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Users,
  UsersRound,
  Wifi,
  WifiOff,
} from "lucide-react";
import { useState } from "react";

import { SiteOfficeProvider, useSiteOffice } from "@/components/site-office/context";
import { useSubmitQueue } from "@/components/site-office/submit-queue";
import { Pill } from "@/components/site-office/ui";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { siteOfficePages, type SiteOfficePage } from "@/lib/access";
import { usePayrollAccess } from "@/lib/payroll/api";
import { cn } from "@/lib/utils";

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
const MOBILE_PRIMARY: readonly SiteOfficePage[] = ["dashboard", "attendance", "employees", "teams"];
const MOBILE_LABELS: Partial<Record<SiteOfficePage | "salary", string>> = {
  dashboard: "Home",
  attendance: "Record",
  employees: "Workers",
};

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
  const payroll = usePayrollAccess();
  const pages: (SiteOfficePage | "salary")[] = [...siteOfficePages(access)];
  if (!payroll.isError && payroll.data?.capabilities.includes("view")) pages.push("salary");
  const [collapsed, setCollapsed] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const more = pages.filter((p) => p === "salary" || !MOBILE_PRIMARY.includes(p));
  return (
    <>
      <div className="lg:grid lg:grid-cols-[auto_minmax(0,1fr)] lg:gap-6">
        <aside
          className={cn(
            "sticky top-20 hidden self-start lg:block print:!hidden",
            collapsed ? "w-14" : "w-52",
          )}
        >
          <nav aria-label="Site Office" className="grid gap-1">
            {pages.map((p) => {
              const item = NAV[p];
              return (
                <Link
                  key={p}
                  to={item.to}
                  search={{}}
                  activeOptions={{ exact: p === "dashboard" }}
                  title={item.label}
                  className="flex h-11 items-center gap-3 rounded-md px-3 text-sm font-medium text-muted-foreground hover:bg-muted data-[status=active]:bg-brand-soft data-[status=active]:text-primary"
                >
                  <item.icon className="size-5 shrink-0" aria-hidden="true" />
                  <span className={collapsed ? "sr-only" : "truncate"}>{item.label}</span>
                </Link>
              );
            })}
            <Button
              type="button"
              variant="ghost"
              onClick={() => setCollapsed((c) => !c)}
              className="mt-2 flex h-11 items-center gap-3 rounded-md px-3 text-sm text-muted-foreground hover:bg-muted"
            >
              {collapsed ? (
                <PanelLeftOpen className="size-5 shrink-0" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="size-5 shrink-0" aria-hidden="true" />
              )}
              <span className={collapsed ? "sr-only" : ""}>
                {collapsed ? "Expand menu" : "Collapse menu"}
              </span>
            </Button>
          </nav>
        </aside>
        <div className="min-w-0 pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-0">
          <SiteBar />
          <Outlet />
        </div>
      </div>
      <nav
        aria-label="Site Office"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t bg-card pb-[env(safe-area-inset-bottom)] lg:hidden print:hidden"
      >
        {MOBILE_PRIMARY.filter((p) => pages.includes(p)).map((p) => {
          const item = NAV[p];
          return (
            <Link
              key={p}
              to={item.to}
              search={{}}
              activeOptions={{ exact: p === "dashboard" }}
              aria-label={item.label}
              className="flex h-16 min-w-0 flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted-foreground data-[status=active]:text-primary"
            >
              <item.icon className="size-5" aria-hidden="true" />
              <span className="max-w-full px-1">{MOBILE_LABELS[p] ?? item.label}</span>
            </Link>
          );
        })}
        <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
          <SheetTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              className="flex h-16 min-w-0 flex-col items-center justify-center gap-1 rounded-none px-1 text-[11px] font-medium text-muted-foreground"
            >
              <Menu className="size-5" aria-hidden="true" />
              More
            </Button>
          </SheetTrigger>
          <SheetContent
            side="bottom"
            className="rounded-t-lg pb-[max(1rem,env(safe-area-inset-bottom))]"
          >
            <SheetHeader>
              <SheetTitle>More</SheetTitle>
            </SheetHeader>
            <div className="grid grid-cols-2 gap-2">
              {more.map((p) => {
                const item = NAV[p];
                return (
                  <Link
                    key={p}
                    to={item.to}
                    search={{}}
                    onClick={() => setMoreOpen(false)}
                    className="flex min-h-14 min-w-0 items-center gap-2 rounded-md border px-2 py-2 text-sm font-medium text-foreground data-[status=active]:border-primary data-[status=active]:text-primary"
                  >
                    <item.icon className="size-5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">{item.label}</span>
                  </Link>
                );
              })}
            </div>
          </SheetContent>
        </Sheet>
      </nav>
    </>
  );
}

function SiteBar() {
  const { sites, site, setSiteId, online } = useSiteOffice();
  const queue = useSubmitQueue();
  const pending = queue.jobs.filter((j) => j.siteId === site?.id && j.status !== "done").length;
  const usable = sites.filter((s) => s.status !== "archived");
  return (
    <div className="mb-5 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 print:hidden">
      {site ? (
        <Select value={site.id} onValueChange={setSiteId}>
          <SelectTrigger
            aria-label="Site"
            className="h-11 min-w-0 w-full max-w-sm bg-card [&>span]:truncate"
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
        <span className="text-sm font-medium text-muted-foreground">Site Office</span>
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
        <Button asChild variant="outline" size="sm" className="hidden h-9 sm:inline-flex">
          <Link to="/modules">Modules</Link>
        </Button>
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
