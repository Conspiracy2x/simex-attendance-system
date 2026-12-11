import { createFileRoute, Link, notFound, redirect } from "@tanstack/react-router";
import { ArrowLeft, Building2, Factory, HardHat } from "lucide-react";

import { ALL_MODULES, MODULE_LABELS, visibleModules, type ModuleId } from "@/lib/access";

export const Route = createFileRoute("/_authenticated/module/$moduleId")({
  beforeLoad: ({ context, params }) => {
    const id = ALL_MODULES.find((m) => m === params.moduleId);
    if (!id) throw notFound();
    if (!visibleModules(context.access).includes(id)) throw redirect({ to: "/access-denied" });
    if (id === "head_office") throw redirect({ to: "/head-office" });
    if (id === "site_office") throw redirect({ to: "/site-office" });
    return { moduleId: id };
  },
  head: () => ({
    meta: [
      { title: "Module — SIMEX Attendance System" },
      { name: "description", content: "View your authorised SIMEX office workspace." },
      { property: "og:title", content: "Module — SIMEX Attendance System" },
      { property: "og:description", content: "View your authorised SIMEX office workspace." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  notFoundComponent: () => (
    <p className="rounded-lg border bg-card p-5 text-sm text-muted-foreground">
      That module does not exist.
    </p>
  ),
  component: ModulePage,
});

const ICONS: Record<ModuleId, typeof Building2> = {
  head_office: Building2,
  site_office: HardHat,
  factory: Factory,
};

function ModulePage() {
  const { moduleId } = Route.useRouteContext();
  const Icon = ICONS[moduleId];
  return (
    <div className="mx-auto max-w-xl">
      <Link
        to="/modules"
        className="inline-flex h-10 items-center gap-2 text-sm font-medium text-primary"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        All modules
      </Link>
      <div className="mt-4 rounded-lg border bg-card p-6 text-center sm:p-10">
        <span className="mx-auto flex size-14 items-center justify-center rounded-md bg-brand-soft text-primary">
          <Icon className="size-7" aria-hidden="true" />
        </span>
        <h1 className="mt-5 text-xl font-semibold tracking-tight text-foreground">
          {MODULE_LABELS[moduleId]}
        </h1>
        <p className="mt-1 text-sm font-medium text-warning">Coming soon</p>
        <p className="mx-auto mt-3 max-w-sm text-sm leading-6 text-muted-foreground">
          {MODULE_LABELS[moduleId]} attendance will be added in a later release.
        </p>
      </div>
    </div>
  );
}
