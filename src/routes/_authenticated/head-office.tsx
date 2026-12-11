import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { OfficeAttendanceView } from "@/components/head-office/attendance";
import { OfficeReports } from "@/components/head-office/reports";
import { OfficeSettings } from "@/components/head-office/settings";
import { SiteOfficeProvider, useSiteOffice } from "@/components/site-office/context";
import { PayrollWorkspace } from "@/components/site-office/payroll-workspace";
import { Empty } from "@/components/site-office/ui";
import { canAdministerSites, visibleModules } from "@/lib/access";
import { usePayrollAccess } from "@/lib/payroll/api";
import { EmployeesView } from "./site-office.employees";
import { LeaveView } from "./site-office.leave";
import { OvertimeView } from "./site-office.overtime";
import { TeamsView } from "./site-office.teams";

const tabs = {
  dashboard: "Dashboard",
  attendance: "Attendance",
  daily: "Daily attendance",
  employees: "Employees",
  overtime: "Overtime",
  leave: "Leave & holidays",
  payroll: "Salary & payroll",
  reports: "Reports",
  settings: "Settings",
} as const;
type Tab = keyof typeof tabs;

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
  const open = (next: Tab) => void navigate({ search: { view: next } });
  if (loading) return <PanelLoading />;
  if (failed) return <PanelError onRetry={retry} />;
  if (!site)
    return (
      <Empty title="Head Office is unavailable">
        <p>Ask the Developer to check the module setup and your access.</p>
      </Empty>
    );

  return (
    <div className="mx-auto min-w-0 max-w-7xl space-y-5">
      <div>
        <Link className="text-sm text-primary hover:underline" to="/modules">
          All departments
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Head Office</h1>
      </div>
      <nav
        aria-label="Head Office pages"
        className="flex flex-wrap gap-1.5 rounded-lg border bg-card p-2"
      >
        {(Object.keys(tabs) as Tab[])
          .filter((tab) => (tab !== "settings" || isAdmin) && (tab !== "payroll" || payrollVisible))
          .map((tab) => (
            <Link
              key={tab}
              to="/head-office"
              search={{ view: tab }}
              aria-current={tab === view ? "page" : undefined}
              className={`inline-flex min-h-10 items-center rounded-md px-2.5 text-sm sm:px-3 ${tab === view ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
            >
              {tabs[tab]}
            </Link>
          ))}
      </nav>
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
    </div>
  );
}
