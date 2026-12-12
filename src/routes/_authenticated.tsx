import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

import { AppHeader } from "@/components/app-header";
import { SubmitQueueProvider } from "@/components/site-office/submit-queue";
import { destinationFor } from "@/lib/access";
import { loadAccessState } from "@/lib/session";

// The session lives in the browser, so this gate runs client-side. It only chooses the
// screen; company data is protected separately by database rules for approved accounts.
export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    const access = await loadAccessState();
    const destination = destinationFor(access);
    if (destination !== "/modules") throw redirect({ to: destination });
    return { access };
  },
  pendingComponent: () => (
    <div className="flex min-h-dvh items-center justify-center bg-background text-sm text-muted-foreground">
      Checking your access…
    </div>
  ),
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  const { access } = Route.useRouteContext();
  return (
    <SubmitQueueProvider key={access.userId} userId={access.userId ?? ""}>
      <div className="min-h-dvh bg-background">
        <AppHeader access={access} />
        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-[100rem] min-w-0 px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-4 sm:px-6 lg:px-8 lg:pt-6"
        >
          <Outlet />
        </main>
      </div>
    </SubmitQueueProvider>
  );
}
