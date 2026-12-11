import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { useSiteOffice } from "@/components/site-office/context";
import { Empty, Field, PageTitle, Pill, WithSite, inputClass } from "@/components/site-office/ui";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { EVENT_LABELS, formatInstant, resolvePolicy, type EventType } from "@/lib/attendance-rules";
import {
  fetchBatches,
  fetchEmployees,
  fetchStaff,
  fetchTeams,
  friendlyError,
  soKeys,
  type Employee,
  type Site,
  type Team,
} from "@/lib/site-office";

export const Route = createFileRoute("/_authenticated/site-office/teams")({
  head: () => ({
    meta: [
      { title: "Teams — SIMEX Attendance System" },
      { name: "description", content: "Manage worker teams and rosters at SIMEX sites." },
      { property: "og:title", content: "Teams — SIMEX Attendance System" },
      { property: "og:description", content: "Manage worker teams and rosters at SIMEX sites." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: () => <WithSite>{(site) => <TeamsView key={site.id} site={site} />}</WithSite>,
});

export function TeamsView({ site }: { site: Site }) {
  const teams = useQuery({ queryKey: soKeys.teams(site.id), queryFn: () => fetchTeams(site.id) });
  const employees = useQuery({
    queryKey: soKeys.employees(site.id),
    queryFn: () => fetchEmployees(site.id),
  });
  const [editing, setEditing] = useState<Team | "new" | null>(null);
  const [roster, setRoster] = useState<string | null>(null);
  const maxSize = resolvePolicy(site.policy).teamMaxSize;
  if (teams.isPending || employees.isPending) return <PanelLoading />;
  if (teams.isError || employees.isError)
    return <PanelError onRetry={() => void Promise.all([teams.refetch(), employees.refetch()])} />;
  const active = employees.data.filter((e) => e.status === "active");
  const rosterTeam = teams.data.find((t) => t.id === roster) ?? null;
  return (
    <div>
      <PageTitle
        title="Teams"
        description={`Groups of workers recorded together. Recommended size: up to ${maxSize} workers.`}
      >
        <Button type="button" className="h-11" onClick={() => setEditing("new")}>
          <Plus className="size-4" aria-hidden="true" /> New team
        </Button>
      </PageTitle>
      {teams.data.length === 0 ? (
        <Empty title="No teams at this site yet">
          <p>
            Create a team, then add its workers. Attendance is taken one team at a time with a
            shared photograph.
          </p>
          <Button type="button" className="h-11" onClick={() => setEditing("new")}>
            Create first team
          </Button>
        </Empty>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {teams.data.map((t) => {
            const count = active.filter((e) => e.team_id === t.id).length;
            const supervisor = employees.data.find((e) => e.id === t.supervisor_employee_id);
            return (
              <li key={t.id} className="grid gap-3 rounded-lg border bg-card p-4">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">{t.name}</p>
                    <p className="truncate text-sm text-muted-foreground">
                      {count} {count === 1 ? "worker" : "workers"}
                      {supervisor ? ` · Supervisor: ${supervisor.full_name}` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap justify-end gap-1">
                    {t.kind === "custom" ? <Pill tone="brand">Temporary group</Pill> : null}
                    {t.status === "inactive" ? <Pill>Inactive</Pill> : null}
                    {count > maxSize ? <Pill tone="warn">Over {maxSize}</Pill> : null}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" className="h-10" onClick={() => setRoster(t.id)}>
                    Roster
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-10"
                    onClick={() => setEditing(t)}
                  >
                    Edit
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {editing ? (
        <TeamDialog
          key={editing === "new" ? "new" : editing.id}
          team={editing === "new" ? null : editing}
          site={site}
          employees={active}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {rosterTeam ? (
        <RosterDialog
          team={rosterTeam}
          site={site}
          teams={teams.data}
          employees={active}
          maxSize={maxSize}
          onClose={() => setRoster(null)}
        />
      ) : null}
    </div>
  );
}

function TeamDialog({
  team,
  site,
  employees,
  onClose,
}: {
  team: Team | null;
  site: Site;
  employees: Employee[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const staff = useQuery({ queryKey: soKeys.staff, queryFn: fetchStaff });
  const [name, setName] = useState(team?.name ?? "");
  const [kind, setKind] = useState(team?.kind ?? "team");
  const [status, setStatus] = useState(team?.status ?? "active");
  const [supervisor, setSupervisor] = useState(team?.supervisor_employee_id ?? "");
  const [manager, setManager] = useState(team?.manager_user_id ?? "");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!name.trim()) return void toast.error("Enter the team name.");
    const values = {
      name: name.trim(),
      kind,
      status,
      supervisor_employee_id: supervisor || null,
      manager_user_id: manager || null,
    };
    setBusy(true);
    const { error } = team
      ? await supabase.from("teams").update(values).eq("id", team.id)
      : await supabase.from("teams").insert({ ...values, site_id: site.id });
    setBusy(false);
    if (error)
      return void toast.error("The team was not saved.", { description: friendlyError(error) });
    toast.success(team ? "Team updated." : "Team created.");
    await queryClient.invalidateQueries({ queryKey: soKeys.all });
    onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{team ? `Edit ${team.name}` : "New team"}</DialogTitle>
          <DialogDescription>{site.name}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Team name" htmlFor="team-name" className="sm:col-span-2">
            <Input
              id="team-name"
              className="h-11"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field
            label="Type"
            htmlFor="team-kind"
            hint="A temporary group is for short-term work such as an overtime crew."
          >
            <select
              id="team-kind"
              className={inputClass}
              value={kind}
              onChange={(e) => setKind(e.target.value)}
            >
              <option value="team">Regular team</option>
              <option value="custom">Temporary group</option>
            </select>
          </Field>
          <Field label="Status" htmlFor="team-status">
            <select
              id="team-status"
              className={inputClass}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </Field>
          <Field label="Team supervisor" htmlFor="team-supervisor">
            <select
              id="team-supervisor"
              className={inputClass}
              value={supervisor}
              onChange={(e) => setSupervisor(e.target.value)}
            >
              <option value="">None</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.full_name} ({e.employee_code})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Responsible manager" htmlFor="team-manager">
            <select
              id="team-manager"
              className={inputClass}
              value={manager}
              onChange={(e) => setManager(e.target.value)}
            >
              <option value="">None</option>
              {(staff.data ?? []).map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  {m.full_name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button type="button" className="h-11" disabled={busy} onClick={() => void save()}>
            {busy ? "Saving…" : "Save team"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RosterDialog({
  team,
  site,
  teams,
  employees,
  maxSize,
  onClose,
}: {
  team: Team;
  site: Site;
  teams: Team[];
  employees: Employee[];
  maxSize: number;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { now } = useSiteOffice();
  const from = new Date(Date.parse(`${now.date}T00:00:00Z`) - 13 * 86400000)
    .toISOString()
    .slice(0, 10);
  const batches = useQuery({
    queryKey: soKeys.batches(site.id, from, now.date),
    queryFn: () => fetchBatches(site.id, from, now.date),
  });
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const members = employees.filter((e) => e.team_id === team.id);
  const others = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees.filter(
      (e) =>
        e.team_id !== team.id &&
        (q === "" ||
          e.full_name.toLowerCase().includes(q) ||
          e.employee_code.toLowerCase().includes(q)),
    );
  }, [employees, team.id, search]);
  const teamName = (id: string | null) =>
    id ? (teams.find((t) => t.id === id)?.name ?? "another team") : null;
  const move = async (e: Employee, to: string | null) => {
    setBusy(e.id);
    const { error } = await supabase.from("employees").update({ team_id: to }).eq("id", e.id);
    setBusy(null);
    if (error)
      return void toast.error("The change was not saved.", { description: friendlyError(error) });
    await queryClient.invalidateQueries({ queryKey: soKeys.employees(site.id) });
  };
  const history = (batches.data ?? []).filter((b) => b.team_id === team.id).slice(0, 20);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{team.name} roster</DialogTitle>
          <DialogDescription>
            {members.length} of a recommended {maxSize} workers. Moving a worker here from another
            team is recorded as a transfer.
          </DialogDescription>
        </DialogHeader>
        {members.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No workers in this team yet. Add them below.
          </p>
        ) : (
          <ul className="grid gap-2">
            {members.map((e) => (
              <li
                key={e.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-md border px-3 py-2 text-sm"
              >
                <span className="min-w-0 truncate">
                  {e.full_name} <span className="text-muted-foreground">({e.employee_code})</span>
                </span>
                <Button
                  type="button"
                  variant="outline"
                  className="h-10"
                  disabled={busy === e.id}
                  onClick={() => void move(e, null)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        <h3 className="mt-2 text-sm font-semibold">Add workers</h3>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-3.5 size-4 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label="Search workers to add"
            placeholder="Search name or employee ID"
            className="h-11 pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <ul className="grid max-h-64 gap-2 overflow-y-auto">
          {others.slice(0, 40).map((e) => (
            <li
              key={e.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-md border px-3 py-2 text-sm"
            >
              <span className="min-w-0">
                <span className="block truncate">{e.full_name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {e.employee_code} · {teamName(e.team_id) ?? "No team"}
                </span>
              </span>
              <Button
                type="button"
                variant="outline"
                className="h-10"
                disabled={busy === e.id}
                onClick={() => void move(e, team.id)}
              >
                {e.team_id ? "Transfer here" : "Add"}
              </Button>
            </li>
          ))}
          {others.length > 40 ? (
            <li className="text-xs text-muted-foreground">
              Showing 40 of {others.length}. Search to narrow the list.
            </li>
          ) : null}
        </ul>
        <h3 className="mt-2 text-sm font-semibold">Attendance in the last 14 days</h3>
        {history.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No team attendance recorded in this period.
          </p>
        ) : (
          <ul className="grid gap-1 text-sm text-muted-foreground">
            {history.map((b) => (
              <li key={b.id}>
                {b.work_date} · {EVENT_LABELS[b.event as EventType]} at{" "}
                {formatInstant(b.submitted_at)}
                {b.exception_status ? ` · exception ${b.exception_status}` : ""}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
