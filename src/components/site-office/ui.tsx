import { Link } from "@tanstack/react-router";
import { MapPin } from "lucide-react";
import type { ReactNode } from "react";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { Site } from "@/lib/site-office";
import { useSiteOffice } from "./context";

export function PageTitle({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="mb-5 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
      <div className="min-w-0">
        <h1 className="break-words text-xl font-semibold text-foreground">{title}</h1>
        {description ? (
          <p className="mt-1 break-words text-sm leading-6 text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {children ? (
        <div className="flex min-w-0 flex-wrap gap-2 [&>button]:min-h-11 [&>button]:whitespace-normal">
          {children}
        </div>
      ) : null}
    </div>
  );
}

export type Tone = "neutral" | "good" | "warn" | "bad" | "brand";
const TONES: Record<Tone, string> = {
  neutral: "bg-muted text-muted-foreground",
  good: "bg-success/10 text-success",
  warn: "bg-warning/10 text-warning",
  bad: "bg-destructive/10 text-destructive",
  brand: "bg-brand-soft text-primary",
};
export function Pill({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium",
        TONES[tone],
      )}
    >
      {children}
    </span>
  );
}
export function decisionTone(status: string): Tone {
  return status === "approved" || status === "active" || status === "confirmed"
    ? "good"
    : status === "rejected" || status === "archived"
      ? "bad"
      : status === "pending"
        ? "warn"
        : "neutral";
}

export function Stat({
  label,
  value,
  hint,
  tone = "neutral",
  interactive = false,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  tone?: Tone;
  /** Set when the card sits inside a link that opens the list behind the number. */
  interactive?: boolean;
}) {
  return (
    <div
      className={cn(
        "h-full rounded-lg border bg-card p-4",
        interactive ? "transition-colors hover:border-primary" : "",
      )}
    >
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p
        className={cn(
          "mt-1 text-2xl font-semibold tabular-nums",
          tone === "bad"
            ? "text-destructive"
            : tone === "warn"
              ? "text-warning"
              : tone === "good"
                ? "text-success"
                : "text-foreground",
        )}
      >
        {value}
      </p>
      {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
      {interactive ? <p className="mt-1 text-xs font-medium text-primary">View list ›</p> : null}
    </div>
  );
}

export function Field({
  label,
  htmlFor,
  hint,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  hint?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid min-w-0 gap-1.5", className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint ? <p className="text-xs leading-5 text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed bg-card p-6 text-center sm:p-10">
      <p className="font-medium text-foreground">{title}</p>
      {children ? (
        <div className="mx-auto mt-2 grid max-w-md justify-items-center gap-3 text-sm leading-6 text-muted-foreground">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** Renders its children with the selected site, or explains why there is none yet. */
export function WithSite({ children }: { children: (site: Site) => ReactNode }) {
  const { site, loading, failed, retry, isAdmin } = useSiteOffice();
  if (loading) return <PanelLoading />;
  if (failed) return <PanelError onRetry={retry} />;
  if (!site)
    return (
      <Empty title="No sites yet">
        <MapPin className="size-8 text-primary" aria-hidden="true" />
        {isAdmin ? (
          <>
            <p>Create your first project site to start adding workers and recording attendance.</p>
            <Button asChild className="h-11">
              <Link to="/site-office/sites">Create first site</Link>
            </Button>
          </>
        ) : (
          <p>
            No site has been assigned to you yet. Ask an Admin or the Developer to assign you to a
            site.
          </p>
        )}
      </Empty>
    );
  return <>{children(site)}</>;
}

export const inputClass =
  "h-11 w-full rounded-md border border-input bg-background px-3 text-sm outline-hidden focus-visible:ring-3 focus-visible:ring-ring/40";
