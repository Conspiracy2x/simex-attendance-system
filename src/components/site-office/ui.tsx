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
    <div className="page-heading min-w-0">
      <div className="min-w-0 flex-1 basis-56">
        <h1 className="break-words font-semibold tracking-tight text-navy">{title}</h1>
        {description ? (
          <p className="mt-1.5 max-w-[65ch] break-words text-sm text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {children ? (
        <div className="flex min-w-0 max-w-full flex-wrap items-end gap-2.5 [&>a]:min-h-11 [&>button]:min-h-11 [&>button]:whitespace-normal">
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
        "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium [&>svg]:shrink-0",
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
        "workspace-card h-full min-w-0",
        interactive ? "transition-colors hover:border-primary" : "",
      )}
    >
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p
        className={cn(
          "mt-1 break-words text-xl font-semibold tracking-tight tabular-nums sm:text-2xl",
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
      {interactive ? <span className="sr-only">View matching records</span> : null}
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
        <div className="mx-auto mt-2 grid max-w-md justify-items-center gap-3 text-sm leading-5 text-muted-foreground">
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
  "h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base outline-hidden focus-visible:ring-3 focus-visible:ring-ring/40";

export function Notice({
  title,
  children,
  tone = "neutral",
  action,
}: {
  title?: string;
  children?: ReactNode;
  tone?: Tone;
  action?: ReactNode;
}) {
  return (
    <div
      role={tone === "bad" ? "alert" : "status"}
      className={cn(
        "flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-3 text-sm leading-5 sm:px-4",
        tone === "bad"
          ? "border-destructive/30 bg-destructive/5"
          : tone === "good"
            ? "border-success/30 bg-success/5"
            : tone === "warn"
              ? "border-warning/30 bg-warning/5"
              : "bg-card",
      )}
    >
      <div className="min-w-0 flex-1">
        {title && <p className="font-semibold">{title}</p>}
        {children && (
          <div className={cn("break-words text-muted-foreground", title && "mt-1")}>{children}</div>
        )}
      </div>
      {action}
    </div>
  );
}

export function AttendanceTotals({
  employees,
  present,
  absent,
  late,
  leave,
  unrecorded,
}: {
  employees?: number;
  present?: number;
  absent?: number;
  late?: number;
  leave?: number;
  unrecorded?: number;
}) {
  const items = [
    ["Employees", employees, "text-foreground"],
    ["Present", present, "text-success"],
    ["Absent", absent, "text-destructive"],
    ["Late", late, "text-warning"],
    ["On leave", leave, "text-info"],
    ["Not recorded", unrecorded, "text-muted-foreground"],
  ] as const;
  return (
    <dl
      className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border bg-border xl:grid-cols-6"
      aria-label="Attendance totals"
    >
      {items.map(([label, value, tone]) => (
        <div className="min-w-0 bg-card px-3 py-2.5 sm:px-4 sm:py-3" key={label}>
          <dt className="text-xs font-medium text-muted-foreground sm:text-sm">{label}</dt>
          <dd
            className={cn(
              "mt-0.5 text-lg font-semibold tracking-tight tabular-nums sm:text-xl",
              value ? tone : "text-foreground",
            )}
          >
            {value ?? "—"}
          </dd>
        </div>
      ))}
    </dl>
  );
}
