import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { MapPin, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { useSiteOffice } from "@/components/site-office/context";
import { MapPicker } from "@/components/site-office/map-picker";
import { Empty, Field, PageTitle, Pill, decisionTone } from "@/components/site-office/ui";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { parsePolygon, type LatLng } from "@/lib/geo";
import { fetchStaff, friendlyError, soKeys, type Site } from "@/lib/site-office";

export const Route = createFileRoute("/_authenticated/site-office/sites")({
  head: () => ({
    meta: [
      { title: "Sites — SIMEX Attendance System" },
      { name: "description", content: "Manage SIMEX project sites and attendance boundaries." },
      { property: "og:title", content: "Sites — SIMEX Attendance System" },
      {
        property: "og:description",
        content: "Manage SIMEX project sites and attendance boundaries.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: SitesPage,
});

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const STATUS_TEXT: Record<string, string> = {
  active: "Active",
  inactive: "Inactive",
  archived: "Archived",
};

function SitesPage() {
  const { sites, loading, failed, retry, isAdmin, setSiteId } = useSiteOffice();
  const [editing, setEditing] = useState<Site | "new" | null>(null);
  if (loading) return <PanelLoading />;
  if (failed) return <PanelError onRetry={retry} />;
  return (
    <div>
      <PageTitle
        title="Sites"
        description={
          isAdmin
            ? "Project sites, their location boundary and working days."
            : "The sites assigned to you."
        }
      >
        {isAdmin ? (
          <Button type="button" className="h-11" onClick={() => setEditing("new")}>
            <Plus className="size-4" aria-hidden="true" /> New site
          </Button>
        ) : null}
      </PageTitle>
      {sites.length === 0 ? (
        <Empty title="No sites yet">
          <p>
            {isAdmin
              ? "Create the first project site, then add its workers and teams."
              : "No site has been assigned to you yet."}
          </p>
          {isAdmin ? (
            <Button type="button" className="h-11" onClick={() => setEditing("new")}>
              Create first site
            </Button>
          ) : null}
        </Empty>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {sites.map((s) => (
            <li key={s.id} className="grid gap-3 rounded-lg border bg-card p-4">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">{s.name}</p>
                  <p className="truncate text-sm text-muted-foreground">
                    {s.code}
                    {s.address ? ` · ${s.address}` : ""}
                  </p>
                </div>
                <Pill tone={decisionTone(s.status)}>{STATUS_TEXT[s.status] ?? s.status}</Pill>
              </div>
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <MapPin className="size-4 shrink-0" aria-hidden="true" />
                {s.latitude === null
                  ? "No location boundary set — attendance cannot be recorded yet"
                  : s.boundary_type === "polygon"
                    ? `Drawn boundary with ${parsePolygon(s.polygon).length} corners`
                    : `Circle of ${s.radius_m} m`}
              </p>
              <p className="text-xs text-muted-foreground">
                Working days:{" "}
                {WEEKDAYS.filter((_, i) => s.working_days.includes(i))
                  .map((d) => d.slice(0, 3))
                  .join(", ") || "none"}
              </p>
              <div className="flex flex-wrap gap-2">
                {s.status !== "archived" ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-10"
                    onClick={() => setSiteId(s.id)}
                  >
                    Work on this site
                  </Button>
                ) : null}
                {isAdmin ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-10"
                    onClick={() => setEditing(s)}
                  >
                    Edit
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {isAdmin ? (
        <p className="mt-4 text-sm text-muted-foreground">
          Working hours and overtime rules for the selected site are under{" "}
          <Link to="/site-office/settings" className="font-medium text-primary">
            Settings
          </Link>
          .
        </p>
      ) : null}
      {editing ? (
        <SiteDialog
          key={editing === "new" ? "new" : editing.id}
          site={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

function SiteDialog({ site, onClose }: { site: Site | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { setSiteId } = useSiteOffice();
  const staff = useQuery({ queryKey: soKeys.staff, queryFn: fetchStaff });
  const managers = (staff.data ?? []).filter((m) => m.role === "manager");
  const [code, setCode] = useState(site?.code ?? "");
  const [name, setName] = useState(site?.name ?? "");
  const [address, setAddress] = useState(site?.address ?? "");
  const [status, setStatus] = useState(site?.status ?? "active");
  const [mode, setMode] = useState<"circle" | "polygon">(
    site?.boundary_type === "polygon" ? "polygon" : "circle",
  );
  const [center, setCenter] = useState<LatLng | null>(
    site && site.latitude !== null && site.longitude !== null
      ? [site.latitude, site.longitude]
      : null,
  );
  const [radius, setRadius] = useState(String(site?.radius_m ?? 200));
  const [accuracy, setAccuracy] = useState(String(site?.max_gps_accuracy_m ?? 100));
  const [polygon, setPolygon] = useState<LatLng[]>(parsePolygon(site?.polygon));
  const [days, setDays] = useState<number[]>(site?.working_days ?? [0, 1, 2, 3, 4, 6]);
  const [assigned, setAssigned] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen =
    assigned ??
    managers.filter((m) => site !== null && m.site_ids.includes(site.id)).map((m) => m.user_id);

  const save = async () => {
    const r = Number(radius);
    const acc = Number(accuracy);
    if (!code.trim() || !name.trim()) return void toast.error("Enter the site name and code.");
    if (!Number.isInteger(r) || r < 20 || r > 5000)
      return void toast.error("The boundary radius must be between 20 and 5,000 metres.");
    if (!Number.isInteger(acc) || acc < 5 || acc > 1000)
      return void toast.error("Location accuracy must be between 5 and 1,000 metres.");
    if (mode === "polygon" && polygon.length > 0 && polygon.length < 3)
      return void toast.error("A drawn boundary needs at least three corners.");
    const middle: LatLng | null =
      mode === "polygon" && polygon.length >= 3
        ? [
            polygon.reduce((a, p) => a + p[0], 0) / polygon.length,
            polygon.reduce((a, p) => a + p[1], 0) / polygon.length,
          ]
        : center;
    const values = {
      code: code.trim().toUpperCase(),
      name: name.trim(),
      address: address.trim(),
      status,
      boundary_type: mode,
      radius_m: r,
      max_gps_accuracy_m: acc,
      polygon: (mode === "polygon" ? polygon : []) as unknown as Exclude<Json, null>,
      latitude: middle ? middle[0] : null,
      longitude: middle ? middle[1] : null,
      working_days: [...days].sort(),
    };
    setBusy(true);
    const result = site
      ? await supabase.from("sites").update(values).eq("id", site.id).select("id").single()
      : await supabase.from("sites").insert(values).select("id").single();
    if (result.error) {
      setBusy(false);
      return void toast.error("The site was not saved.", {
        description: friendlyError(result.error),
      });
    }
    if (staff.isSuccess) {
      const { error } = await supabase.rpc("set_site_managers", {
        _site_id: result.data.id,
        _user_ids: chosen,
      });
      if (error)
        toast.error("The site was saved, but its managers were not.", {
          description: friendlyError(error),
        });
    }
    setBusy(false);
    toast.success(site ? "Site updated." : "Site created.");
    if (!site) setSiteId(result.data.id);
    await queryClient.invalidateQueries({ queryKey: soKeys.all });
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{site ? `Edit ${site.name}` : "New site"}</DialogTitle>
          <DialogDescription>
            Managers can only record attendance while standing inside the boundary you set here.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Site name" htmlFor="site-name">
            <Input
              id="site-name"
              className="h-11"
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field
            label="Site code"
            htmlFor="site-code"
            hint="A short unique code, for example PADMA-02."
          >
            <Input
              id="site-code"
              className="h-11 uppercase"
              value={code}
              maxLength={20}
              onChange={(e) => setCode(e.target.value)}
            />
          </Field>
          <Field label="Project address" htmlFor="site-address" className="sm:col-span-2">
            <Textarea
              id="site-address"
              value={address}
              maxLength={300}
              rows={2}
              onChange={(e) => setAddress(e.target.value)}
            />
          </Field>
          <Field
            label="Status"
            htmlFor="site-status"
            hint="Inactive sites stop accepting attendance. Archived sites are hidden but keep their history."
          >
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger id="site-status" className="h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="inactive">Inactive</SelectItem>
                <SelectItem value="archived">Archived</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="Boundary shape" htmlFor="site-boundary">
            <Select
              value={mode}
              onValueChange={(v) => setMode(v === "polygon" ? "polygon" : "circle")}
            >
              <SelectTrigger id="site-boundary" className="h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="circle">Circle around a point</SelectItem>
                <SelectItem value="polygon">Drawn shape</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <div className="grid gap-2 sm:col-span-2">
            <p className="text-sm font-medium">
              {mode === "circle"
                ? "Tap the map at the centre of the site"
                : "Tap the map at each corner of the site, in order"}
            </p>
            <MapPicker
              center={center}
              radius={Number(radius) || 200}
              mode={mode}
              polygon={polygon}
              onPick={(p) => (mode === "circle" ? setCenter(p) : setPolygon((cur) => [...cur, p]))}
            />
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {mode === "circle" ? (
                <span>
                  {center
                    ? `Centre: ${center[0].toFixed(5)}, ${center[1].toFixed(5)}`
                    : "No centre chosen yet"}
                </span>
              ) : (
                <span>{polygon.length} corners</span>
              )}
              {mode === "polygon" && polygon.length > 0 ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9"
                    onClick={() => setPolygon((cur) => cur.slice(0, -1))}
                  >
                    Undo last corner
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9"
                    onClick={() => setPolygon([])}
                  >
                    Clear shape
                  </Button>
                </>
              ) : null}
            </div>
          </div>
          {mode === "circle" ? (
            <Field label="Radius (metres)" htmlFor="site-radius">
              <Input
                id="site-radius"
                className="h-11"
                inputMode="numeric"
                value={radius}
                onChange={(e) => setRadius(e.target.value)}
              />
            </Field>
          ) : null}
          <Field
            label="Required location accuracy (metres)"
            htmlFor="site-accuracy"
            hint="Readings less accurate than this are refused."
          >
            <Input
              id="site-accuracy"
              className="h-11"
              inputMode="numeric"
              value={accuracy}
              onChange={(e) => setAccuracy(e.target.value)}
            />
          </Field>
          <fieldset className="sm:col-span-2">
            <legend className="mb-2 text-sm font-medium">Weekly working days</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {WEEKDAYS.map((d, i) => (
                <label
                  key={d}
                  className="flex min-h-11 items-center gap-3 rounded-md border px-3 text-sm"
                >
                  <Checkbox
                    checked={days.includes(i)}
                    onCheckedChange={(c) =>
                      setDays((cur) =>
                        c === true ? [...new Set([...cur, i])] : cur.filter((x) => x !== i),
                      )
                    }
                  />
                  {d}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="sm:col-span-2">
            <legend className="mb-2 text-sm font-medium">Managers for this site</legend>
            {staff.isPending ? (
              <p className="text-sm text-muted-foreground">Loading managers…</p>
            ) : managers.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No approved Manager accounts yet. Developers and Admins can already work on every
                site.
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {managers.map((m) => (
                  <label
                    key={m.user_id}
                    className="flex min-h-11 items-center gap-3 rounded-md border px-3 text-sm"
                  >
                    <Checkbox
                      checked={chosen.includes(m.user_id)}
                      onCheckedChange={(c) =>
                        setAssigned(
                          c === true
                            ? [...new Set([...chosen, m.user_id])]
                            : chosen.filter((x) => x !== m.user_id),
                        )
                      }
                    />
                    <span className="min-w-0 truncate">{m.full_name}</span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button type="button" className="h-11" onClick={() => void save()} disabled={busy}>
            {busy ? "Saving…" : "Save site"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
