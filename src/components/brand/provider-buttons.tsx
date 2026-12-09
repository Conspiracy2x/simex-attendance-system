import { LovableMark } from "@lovable.dev/cloud-auth-js/react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";

const OAUTH_ERROR =
  "Sign-in did not complete. If you do not have an account yet, you need an invitation for this exact email address.";

const lovableAuth = import.meta.env["VITE_SIMEX_LOVABLE_AUTH"] === "true";
const nativeGoogle = import.meta.env["VITE_SIMEX_GOOGLE_AUTH"] === "true";

export function ProviderButtons({
  onError,
  registration = false,
}: {
  onError: (message: string | null) => void;
  registration?: boolean;
}) {
  const [busy, setBusy] = useState<"google" | "lovable" | null>(null);

  if (!lovableAuth && (!nativeGoogle || registration)) return null;

  const signIn = async (provider: "google" | "lovable") => {
    onError(null);
    setBusy(provider);
    try {
      const redirectTo = window.location.origin;
      const result = lovableAuth
        ? await (
            await import("@/integrations/lovable/index")
          ).lovable.auth.signInWithOAuth(provider, { redirect_uri: redirectTo })
        : await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo } });
      if (result.error) onError(OAUTH_ERROR);
    } catch {
      onError(OAUTH_ERROR);
    }
    setBusy(null);
  };

  return (
    <>
      <OrDivider />
      <div className="grid gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={busy !== null}
          onClick={() => void signIn("google")}
          className="google-button h-12 w-full gap-2.5 px-3 text-sm font-medium"
        >
          <svg
            aria-hidden="true"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            className="size-[18px]"
          >
            <path
              fill="#4285F4"
              d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
            />
            <path
              fill="#34A853"
              d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
            />
            <path
              fill="#FBBC05"
              d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
            />
            <path
              fill="#EA4335"
              d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
            />
          </svg>
          Continue with Google
        </Button>
        {lovableAuth ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void signIn("lovable")}
            className="h-12 w-full gap-2.5 px-3 text-sm font-medium"
          >
            <LovableMark className="size-[18px]" />
            Continue with Lovable
          </Button>
        ) : null}
      </div>
    </>
  );
}

function OrDivider() {
  return (
    <div className="my-5 flex items-center gap-3 text-xs text-muted-foreground">
      <span className="h-px flex-1 bg-border" />
      or
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}
