import { Link, useNavigate } from "@tanstack/react-router";
import { LogOut } from "lucide-react";

import { Wordmark } from "@/components/brand/wordmark";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { ROLE_LABELS, type AccessState } from "@/lib/access";

export function AppHeader({ access }: { access: AccessState }) {
  const navigate = useNavigate();
  const signOut = async () => {
    await supabase.auth.signOut();
    await navigate({ to: "/", replace: true });
  };
  return (
    <header className="sticky top-0 z-30 border-b bg-card pt-[env(safe-area-inset-top)] print:hidden">
      <div className="mx-auto grid h-14 w-full max-w-7xl grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 sm:px-6">
        <Link to="/modules" aria-label="Modules" className="min-w-0">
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
            onClick={() => void signOut()}
            className="h-10 shrink-0 gap-2"
          >
            <LogOut className="size-4" aria-hidden="true" />
            Sign out
          </Button>
        </div>
      </div>
    </header>
  );
}
