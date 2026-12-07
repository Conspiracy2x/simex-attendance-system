import { createFileRoute, Link } from "@tanstack/react-router";

import { AuthShell } from "@/components/brand/auth-shell";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/access-denied")({
  head: () => ({
    meta: [
      { title: "Access denied — SIMEX Attendance System" },
      { property: "og:title", content: "Access denied — SIMEX Attendance System" },
      { property: "og:description", content: "Access denied." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "description", content: "Access denied." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: AccessDeniedPage,
});

function AccessDeniedPage() {
  return (
    <AuthShell
      title="Access denied"
      description="Your account is not allowed to open that section. If you need it, ask the SIMEX Developer to update your access."
    >
      <Button asChild variant="outline" className="h-12 w-full">
        <Link to="/modules">Back to modules</Link>
      </Button>
    </AuthShell>
  );
}
