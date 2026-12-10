import type { ReactNode } from "react";

import siteImage from "@/assets/simex-construction.png.asset.json";
import { branding } from "@/lib/branding";
import { Wordmark } from "./wordmark";

/** Shared frame for sign-in and account screens: form on the left, site photo on wide screens. */
export function AuthShell({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="grid min-h-dvh bg-background lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <main className="flex min-w-0 flex-col px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-6 sm:px-10">
        <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
          <Wordmark />
          <span className="text-xs font-medium text-muted-foreground">Attendance System</span>
        </header>
        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-10">
          <h1 className="break-words text-2xl font-semibold text-foreground">{title}</h1>
          {description ? (
            <p className="mt-2 break-words text-sm leading-6 text-muted-foreground">
              {description}
            </p>
          ) : null}
          <div className="mt-7">{children}</div>
          {footer ? <div className="mt-6 text-sm text-muted-foreground">{footer}</div> : null}
        </div>
        <p className="text-center text-xs text-muted-foreground">
          {branding.company} · Authorised staff only
        </p>
      </main>
      <aside className="relative hidden overflow-hidden bg-navy lg:block">
        <img
          src={siteImage.url}
          alt="SIMEX engineers reviewing bridge pier construction on site"
          className="absolute inset-0 h-full w-full object-cover opacity-55"
        />
        <div className="absolute inset-x-0 bottom-0 bg-navy/85 p-10">
          <div className="h-1 w-12 rounded-sm bg-brand" />
          <p className="mt-5 max-w-md text-2xl font-semibold leading-snug text-navy-foreground">
            Site attendance for every team, on every project.
          </p>
          <p className="mt-2 max-w-md text-sm leading-6 text-navy-foreground/75">
            Access is by invitation and approved individually by {branding.company}.
          </p>
        </div>
      </aside>
    </div>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive"
    >
      {message}
    </p>
  );
}
