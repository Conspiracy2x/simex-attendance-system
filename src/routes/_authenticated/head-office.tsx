import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import {
  Banknote,
  BarChart3,
  CalendarDays,
  ClipboardCheck,
  Clock,
  LayoutDashboard,
  ListChecks,
  Settings,
  Users,
} from "lucide-react";

import { OfficeAttendanceView } from "@/components/head-office/attendance";
import { OfficeReports } from "@/components/head-office/reports";
import { OfficeSettings } from "@/components/head-office/settings";
import { SiteOfficeProvider, useSiteOffice } from "@/components/site-office/context";
import { PayrollWorkspace } from "@/components/site-office/payroll-workspace";
import { Empty } from "@/components/site-office/ui";
import { WorkspaceShell } from "@/components/workspace-shell";
import { canAdministerSites, visibleModules } from "@/lib/access";
import { usePayrollAccess } from "@/lib/payroll/api";
import { EmployeesView } from "./site-office.employees";
import { LeaveView } from "./site-office.leave";
import { OvertimeView } from "./site-office.overtime";
import { TeamsView } from "./site-office.teams";

const tabs = {
  dashboard: { label: "Dashboard", short: "Home", icon: LayoutDashboard },
  attendance: { label: "Attendance", short: "Record", icon: ClipboardCheck },
  daily: { label: "Daily attendance", icon: ListChecks },
  employees: { label: "Employees", short: "People", icon: Users },
  overtime: { label: "Overtime", icon: Clock },
  leave: { label: "Leave & holidays", icon: CalendarDays },
  payroll: { label: "Salary & payroll", short: "Payroll", icon: Banknote },
  reports: { label: "Reports", icon: BarChart3 },
  settings: { label: "Settings", icon: Settings },
} as const;
type Tab = keyof typeof tabs;
const GROUPS = [
  { label: "Daily work", keys: ["dashboard", "attendance", "daily"] },
  { label: "People", keys: ["employees", "leave"] },
  { label: "Payroll & reports", keys: ["payroll", "overtime", "reports"] },
  { label: "Setup", keys: ["settings"] },
] as const;

export const Route = createFileRoute("/_authenticated/head-office")({
  validateSearch: z.object({
    view: z
      .enum([
        "dashboard",
        "attendance",
        "daily",
        "employees",
        "overtime",
        "leave",
        "payroll",
        "reports",
        "settings",
      ])
      .optional(),
    employee: z.uuid().optional(),
    month: z.iso.date().optional(),
    date: z.iso.date().optional(),
    q: z.string().optional(),
  }),
  beforeLoad: ({ context, search }) => {
    if (
      !visibleModules(context.access).includes("head_office") ||
      (search.view === "settings" && !canAdministerSites(context.access))
    ) {
      throw redirect({ to: "/access-denied" });
    }
  },
  head: () => ({
    meta: [
      { title: "Head Office — SIMEX Attendance System" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: HeadOffice,
});

function HeadOffice() {
  const { access } = Route.useRouteContext();
  return (
    <SiteOfficeProvider access={access} department="head_office">
      <OfficeWorkspace />
    </SiteOfficeProvider>
  );
}

function OfficeWorkspace() {
  const { site, isAdmin, loading, failed, retry } = useSiteOffice();
  const { view = "dashboard", employee, month, date, q } = Route.useSearch();
  const navigate = Route.useNavigate();
  const payroll = usePayrollAccess();
  const payrollVisible = payroll.isSuccess && payroll.data.capabilities.includes("view");
  const open = (next: Tab, date?: string) =>
    void navigate({ search: { view: next, ...(date ? { date } : {}) } });
  if (loading) return <PanelLoading />;
  if (failed) return <PanelError onRetry={retry} />;
  if (!site)
    return (
      <Empty title="Head Office is unavailable">
        <p>Ask the Developer to check the module setup and your access.</p>
      </Empty>
    );

  const allowed = (tab: Tab) =>
    (tab !== "settings" || isAdmin) && (tab !== "payroll" || payrollVisible);
  const itemFor = (tab: Tab) => ({
    ...tabs[tab],
    to: "/head-office",
    search: { view: tab },
    active: tab === view,
  });
  const groups = GROUPS.map((group) => ({
    label: group.label,
    items: group.keys.filter(allowed).map(itemFor),
  }));
  const primary = (["dashboard", "attendance", "employees", "payroll"] as const)
    .filter(allowed)
    .map(itemFor);
  return (
    <WorkspaceShell department="Head Office" groups={groups} primary={primary}>
      {view === "dashboard" && (
        <OfficeAttendanceView key="dashboard" site={site} dashboard open={open} />
      )}
      {view === "attendance" && <OfficeAttendanceView key="attendance" site={site} open={open} />}
      {view === "daily" && (
        <OfficeReports
          key={`daily/${date ?? ""}/${q ?? ""}`}
          site={site}
          daily
          {...(date ? { initialDate: date } : {})}
          {...(q ? { initialSearch: q } : {})}
        />
      )}
      {view === "reports" && <OfficeReports key="reports" site={site} />}
      {view === "employees" && (
        <div className="grid gap-4">
          <EmployeesView site={site} />
          <details className="rounded-lg border bg-card p-3">
            <summary className="cursor-pointer font-medium">Office teams</summary>
            <div className="mt-3">
              <TeamsView site={site} />
            </div>
          </details>
        </div>
      )}
      {view === "overtime" && <OvertimeView site={site} />}
      {view === "leave" && <LeaveView site={site} />}
      {view === "settings" && <OfficeSettings site={site} />}
      {view === "payroll" &&
        (payroll.isPending ? (
          <PanelLoading />
        ) : payrollVisible ? (
          <PayrollWorkspace
            key={`${site.id}/${employee ?? ""}/${month ?? ""}`}
            {...(employee ? { initialEmployee: employee } : {})}
            {...(month ? { initialMonth: month.slice(0, 7) } : {})}
          />
        ) : (
          <Empty title="Salary access required">
            <p>Ask the Developer if you need to work with office payroll.</p>
          </Empty>
        ))}
    </WorkspaceShell>
  );
}
