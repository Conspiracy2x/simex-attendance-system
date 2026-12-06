import { createFileRoute, Link } from "@tanstack/react-router";

import { AuthShell } from "@/components/brand/auth-shell";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/invalid-invitation")({
  head: () => ({
    meta: [
      { title: "Invitation not valid — SIMEX Attendance System" },
      { name: "description", content: "Invitation not valid." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: InvalidInvitationPage,
});

function InvalidInvitationPage() {
  return (
    <AuthShell title="Invitation not valid" description="This invitation has expired, has already been used, was cancelled, or belongs to a different email address. Ask the SIMEX Developer for a new invitation.">
      <Button asChild variant="outline" className="h-12 w-full">
        <Link to="/">Back to sign in</Link>
      </Button>
    </AuthShell>
  );
}
