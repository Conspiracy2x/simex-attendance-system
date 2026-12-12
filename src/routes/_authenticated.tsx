import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Outlet, redirect, useRouter } from "@tanstack/react-router";

import { AppHeader } from "@/components/app-header";
import { SubmitQueueProvider } from "@/components/site-office/submit-queue";
import { accessFingerprint, destinationFor } from "@/lib/access";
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
  const fingerprint = accessFingerprint(access);
  const router = useRouter();
  const client = useQueryClient();
  const [retiredAccess, setRetiredAccess] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let checking = false;
    async function refreshAccess() {
      if (checking || !navigator.onLine || document.visibilityState === "hidden") return;
      checking = true;
      try {
        const current = await loadAccessState();
        if (stopped || accessFingerprint(current) === fingerprint) return;
        setRetiredAccess(fingerprint);
        await client.cancelQueries();
        if (stopped) return;
        client.clear();
        await router.invalidate();
      } catch {
        // Existing route/RLS guards remain authoritative during an unstable connection.
      } finally {
        checking = false;
      }
    }
    const refresh = () => void refreshAccess();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [client, fingerprint, router]);

  if (retiredAccess === fingerprint)
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        Refreshing your access…
      </p>
    );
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
