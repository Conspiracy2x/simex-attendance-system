import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";

import { supabase } from "@/integrations/supabase/client";
import { SIGNED_OUT, destinationFor, type AccessState, type Destination } from "@/lib/access";
import { loadAccessState } from "@/lib/session";

/**
 * Keeps a public screen in step with the session: a signed-in person is sent to the
 * screen their account status allows. `requireSession` also sends signed-out visitors to sign-in.
 */
export function useSessionRedirect(here: Destination, requireSession = false) {
  const navigate = useNavigate();
  const [checking, setChecking] = useState(true);
  const [state, setState] = useState<AccessState>(SIGNED_OUT);

  const refresh = useCallback(async () => {
    try {
      const next = await loadAccessState();
      const destination = destinationFor(next);
      if ((next.signedIn || requireSession) && destination !== here) {
        await navigate({ to: destination, replace: true });
        return;
      }
      setState(next);
    } catch {
      /* stay on this screen; the form shows its own errors */
    }
    setChecking(false);
  }, [here, navigate, requireSession]);

  useEffect(() => {
    void refresh();
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_IN" || event === "SIGNED_OUT") setTimeout(() => void refresh(), 0);
    });
    return () => data.subscription.unsubscribe();
  }, [refresh]);

  return { checking, state, refresh };
}
