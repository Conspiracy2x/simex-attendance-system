import { createFileRoute, Link } from "@tanstack/react-router";
import { Building2, ChevronRight, Factory, HardHat, ShieldCheck } from "lucide-react";

import { MODULE_LABELS, canOpenDeveloperPanel, visibleModules, type ModuleId } from "@/lib/access";

export const Route = createFileRoute("/_authenticated/modules")({
  head: () => ({
    meta: [
      { title: "Modules — SIMEX Attendance System" },
      { name: "description", content: "Choose an authorised SIMEX workspace." },
      { property: "og:title", content: "Modules — SIMEX Attendance System" },
      { property: "og:description", content: "Choose an authorised SIMEX workspace." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: ModulesPage,
});

const MODULE_INFO: Record<ModuleId, { Icon: typeof Building2; note: string }> = {
  head_office: { Icon: Building2, note: "Office attendance and payroll" },
  site_office: { Icon: HardHat, note: "Construction site attendance" },
  factory: { Icon: Factory, note: "Coming soon" },
};

function ModulesPage() {
  const { access } = Route.useRouteContext();
  const modules = visibleModules(access);
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-xl font-semibold tracking-tight text-foreground">
        Welcome{access.fullName ? `, ${access.fullName.split(" ")[0]}` : ""}
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">Choose where you want to work.</p>

      {modules.length === 0 ? (
        <p className="mt-6 rounded-lg border bg-card p-5 text-sm leading-6 text-muted-foreground">
          No modules are assigned to your account yet. Ask the SIMEX Developer to assign one.
        </p>
      ) : (
        <ul className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {modules.map((id) => {
            const { Icon, note } = MODULE_INFO[id];
            return (
              <li key={id}>
                <Link
                  to="/module/$moduleId"
                  params={{ moduleId: id }}
                  className="grid min-h-20 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 rounded-lg border bg-card p-4 transition-colors hover:border-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:min-h-36 sm:grid-cols-1 sm:items-start sm:p-5"
                >
                  <span className="flex size-11 items-center justify-center rounded-md bg-brand-soft text-primary">
                    <Icon className="size-6" aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-base font-semibold text-foreground">
                      {MODULE_LABELS[id]}
                    </span>
                    <span className="block truncate text-sm text-muted-foreground">{note}</span>
                  </span>
                  <ChevronRight
                    className="size-5 shrink-0 text-muted-foreground sm:hidden"
                    aria-hidden="true"
                  />
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      {canOpenDeveloperPanel(access) ? (
        <Link
          to="/developer"
          className="mt-6 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 rounded-lg border bg-navy p-4 text-navy-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <ShieldCheck className="size-6 shrink-0" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block font-semibold">Developer control panel</span>
            <span className="block truncate text-sm text-navy-foreground/75">
              Invitations, approvals and account activity
            </span>
          </span>
          <ChevronRight className="size-5 shrink-0" aria-hidden="true" />
        </Link>
      ) : null}
    </div>
  );
}
