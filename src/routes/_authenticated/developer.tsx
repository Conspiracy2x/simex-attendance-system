import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { z } from "zod";

import { AccountsPanel } from "@/components/developer/accounts-panel";
import { ActivityPanel } from "@/components/developer/activity-panel";
import { InvitationsPanel } from "@/components/developer/invitations-panel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { canOpenDeveloperPanel } from "@/lib/access";

export const Route = createFileRoute("/_authenticated/developer")({
  validateSearch: z.object({
    view: z.enum(["requests", "accounts", "invitations", "activity"]).optional(),
  }),
  beforeLoad: ({ context }) => {
    if (!canOpenDeveloperPanel(context.access)) throw redirect({ to: "/access-denied" });
  },
  head: () => ({
    meta: [
      { title: "Developer control panel — SIMEX Attendance System" },
      {
        name: "description",
        content: "Manage SIMEX account access, invitations and activity history.",
      },
      { property: "og:title", content: "Developer control panel — SIMEX Attendance System" },
      {
        property: "og:description",
        content: "Manage SIMEX account access, invitations and activity history.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: DeveloperPage,
});

function DeveloperPage() {
  const { access } = Route.useRouteContext();
  const { view = "requests" } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <div>
      <Link
        to="/modules"
        className="inline-flex h-10 items-center gap-2 text-sm font-medium text-primary"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        All modules
      </Link>
      <h1 className="mt-2 text-xl font-semibold tracking-tight text-foreground">
        Developer control panel
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Invite people, approve accounts and review activity.
      </p>
      <Tabs
        value={view}
        onValueChange={(next) => void navigate({ search: { view: next as typeof view } })}
        className="mt-5"
      >
        <TabsList className="grid h-auto w-full grid-cols-2 sm:inline-grid sm:w-auto sm:grid-cols-4">
          <TabsTrigger value="requests" className="h-10">
            Requests
          </TabsTrigger>
          <TabsTrigger value="accounts" className="h-10">
            Accounts
          </TabsTrigger>
          <TabsTrigger value="invitations" className="h-10">
            Invitations
          </TabsTrigger>
          <TabsTrigger value="activity" className="h-10">
            Activity
          </TabsTrigger>
        </TabsList>
        <TabsContent value="requests" className="mt-4">
          <AccountsPanel currentUserId={access.userId} onlyPending />
        </TabsContent>
        <TabsContent value="accounts" className="mt-4">
          <AccountsPanel currentUserId={access.userId} />
        </TabsContent>
        <TabsContent value="invitations" className="mt-4">
          <InvitationsPanel />
        </TabsContent>
        <TabsContent value="activity" className="mt-4">
          <ActivityPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}
