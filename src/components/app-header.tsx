import { Link, useNavigate } from "@tanstack/react-router";
import { LogOut } from "lucide-react";
import { useState } from "react";

import { Wordmark } from "@/components/brand/wordmark";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useSubmitQueue } from "@/components/site-office/submit-queue";
import { supabase } from "@/integrations/supabase/client";
import { ROLE_LABELS, type AccessState } from "@/lib/access";

export function AppHeader({ access }: { access: AccessState }) {
  const navigate = useNavigate();
  const queue = useSubmitQueue();
  const [confirm, setConfirm] = useState(false);
  const pending = queue.jobs.filter((j) => j.status !== "done").length;
  const signOut = async () => {
    await supabase.auth.signOut();
    await navigate({ to: "/", replace: true });
  };
  return (
    <header className="sticky top-0 z-30 border-b bg-card pt-[env(safe-area-inset-top)] print:hidden">
      <div className="mx-auto grid h-14 w-full max-w-[100rem] grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 sm:px-6 lg:px-8">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-2 focus:rounded-md focus:bg-card focus:px-3 focus:py-2"
        >
          Skip to content
        </a>
        <Link to="/modules" aria-label="Departments" className="min-w-0">
          <Wordmark />
        </Link>
        <div className="flex items-center gap-3">
          <div className="hidden min-w-0 text-right text-xs leading-4 sm:block">
            <p className="max-w-48 truncate font-medium text-foreground">
              {access.fullName || access.email}
            </p>
            <p className="text-muted-foreground">{access.role ? ROLE_LABELS[access.role] : ""}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => (pending > 0 ? setConfirm(true) : void signOut())}
            className="h-11 shrink-0 gap-2 px-2.5 sm:px-3"
          >
            <LogOut className="size-4" aria-hidden="true" />
            Sign out
          </Button>
        </div>
      </div>
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{pending} pending captures</DialogTitle>
            <DialogDescription>
              These captures are not confirmed attendance. They stay on this browser for this
              account, but sending pauses when you sign out. Expired evidence will require a new
              capture.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              className="min-h-11"
              onClick={() => {
                setConfirm(false);
                void signOut();
              }}
            >
              Sign out anyway
            </Button>
            <Button className="min-h-11" onClick={() => setConfirm(false)}>
              Stay signed in
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </header>
  );
}
