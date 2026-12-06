import { useQuery } from "@tanstack/react-query";

import { formatDateTime } from "@/lib/session";
import { developerKeys, fetchActivity } from "./data";
import { PanelEmpty, PanelError, PanelLoading } from "./panel-states";

const ACTION_LABELS: Record<string, string> = {
  registration: "Registered",
  developer_bootstrap_verified: "Developer account verified",
  invitation_created: "Created an invitation",
  invitation_revoked: "Cancelled an invitation",
  account_active: "Approved or updated an account",
  account_rejected: "Rejected an account",
  account_suspended: "Suspended an account",
  account_deactivated: "Deactivated an account",
};

export function ActivityPanel() {
  const query = useQuery({ queryKey: developerKeys.activity, queryFn: fetchActivity });
  if (query.isPending) return <PanelLoading />;
  if (query.isError) return <PanelError onRetry={() => void query.refetch()} />;
  const { audit, logins, names } = query.data;
  const name = (id: string | null) => (id ? (names.get(id) ?? "Unknown account") : "System");

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section aria-labelledby="audit-heading">
        <h2 id="audit-heading" className="text-sm font-semibold text-foreground">
          Account history
        </h2>
        {audit.length === 0 ? (
          <div className="mt-3">
            <PanelEmpty>No account history yet.</PanelEmpty>
          </div>
        ) : (
          <ul className="mt-3 divide-y rounded-lg border bg-card">
            {audit.map((entry) => {
              const details = entry.details as Record<string, unknown> | null;
              const email =
                details && typeof details["email"] === "string" ? details["email"] : null;
              const subject =
                entry.subject_id && entry.subject_id !== entry.actor_id
                  ? names.get(entry.subject_id)
                  : null;
              return (
                <li key={entry.id} className="px-4 py-3 text-sm">
                  <p className="text-foreground">
                    <span className="font-medium">{name(entry.actor_id)}</span> ·{" "}
                    {ACTION_LABELS[entry.action] ?? entry.action}
                    {subject ? `: ${subject}` : email ? `: ${email}` : ""}
                  </p>
                  <p className="text-xs tabular-nums text-muted-foreground">
                    {formatDateTime(entry.created_at)}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section aria-labelledby="login-heading">
        <h2 id="login-heading" className="text-sm font-semibold text-foreground">
          Sign-in history
        </h2>
        {logins.length === 0 ? (
          <div className="mt-3">
            <PanelEmpty>No sign-ins recorded yet.</PanelEmpty>
          </div>
        ) : (
          <ul className="mt-3 divide-y rounded-lg border bg-card">
            {logins.map((entry) => (
              <li
                key={entry.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 px-4 py-3 text-sm"
              >
                <span className="truncate font-medium text-foreground">{name(entry.user_id)}</span>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {formatDateTime(entry.created_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
