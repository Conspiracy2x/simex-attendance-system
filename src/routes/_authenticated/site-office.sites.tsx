import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { LocateFixed, MapPin, Plus, RotateCcw, Search, Trash2, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { useSiteOffice } from "@/components/site-office/context";
import { DeleteSiteDialog } from "@/components/site-office/delete-site-dialog";
import { MAX_RADIUS, MIN_RADIUS, MapPicker } from "@/components/site-office/map-picker";
import { Empty, Field, PageTitle, Pill, decisionTone } from "@/components/site-office/ui";
import { useGps } from "@/components/site-office/use-gps";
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
import { hasBoundary, parseCoordinates, parsePolygon, type LatLng } from "@/lib/geo";
import { searchPlaces, type PlaceResult } from "@/lib/places.functions";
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
  const navigate = useNavigate();
  const [editing, setEditing] = useState<Site | "new" | null>(null);
  const [deleting, setDeleting] = useState<Site | null>(null);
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
                {!hasBoundary(s)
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
                    onClick={() => {
                      setSiteId(s.id);
                      void navigate({ to: "/site-office" });
                    }}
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
                {isAdmin ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-10 text-destructive"
                    onClick={() => setDeleting(s)}
                  >
                    <Trash2 className="size-4" aria-hidden="true" /> Delete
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
      {deleting ? <DeleteSiteDialog site={deleting} onClose={() => setDeleting(null)} /> : null}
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

  // Every boundary edit can be undone until the site is saved.
  type Shape = { center: LatLng | null; radius: string; polygon: LatLng[] };
  const [past, setPast] = useState<Shape[]>([]);
  const edit = (next: Partial<Shape>) => {
    setPast((cur) => [...cur.slice(-49), { center, radius, polygon }]);
    if (next.center !== undefined) setCenter(next.center);
    if (next.radius !== undefined) setRadius(next.radius);
    if (next.polygon !== undefined) setPolygon(next.polygon);
  };
  const undo = () => {
    const prev = past[past.length - 1];
    if (!prev) return;
    setPast((cur) => cur.slice(0, -1));
    setCenter(prev.center);
    setRadius(prev.radius);
    setPolygon(prev.polygon);
  };

  // The person's own position is shown on the map as soon as the device allows it.
  const gps = useGps();
  const locate = gps.locate;
  const here = gps.state.status === "ready" ? gps.state.reading : null;
  const [focus, setFocus] = useState<{ point: LatLng; key: number } | null>(null);
  const goTo = (point: LatLng) => setFocus((f) => ({ point, key: (f?.key ?? 0) + 1 }));
  const follow = useRef(center === null && polygon.length === 0);
  useEffect(() => {
    locate();
  }, [locate]);
  useEffect(() => {
    if (!here || !follow.current) return;
    follow.current = false;
    setFocus((f) => ({ point: [here.latitude, here.longitude], key: (f?.key ?? 0) + 1 }));
  }, [here]);

  const findPlaces = useServerFn(searchPlaces);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<PlaceResult[] | null>(null);
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const [pin, setPin] = useState<LatLng | null>(null);
  const show = (point: LatLng) => {
    setPin(point);
    goTo(point);
    setResults(null);
  };
  const runSearch = async () => {
    const text = query.trim();
    setSearchNote(null);
    setResults(null);
    if (text.length < 2) return;
    const coords = parseCoordinates(text);
    if (coords) return show(coords);
    setSearching(true);
    try {
      const near = center ?? polygon[0] ?? (here ? [here.latitude, here.longitude] : null);
      const found = await findPlaces({ data: { query: text, near: near as LatLng | null } });
      if (found.error) setSearchNote(found.error);
      else if (found.results.length === 0)
        setSearchNote("Nothing found. Try a nearby area or road name, or enter GPS coordinates.");
      else setResults(found.results);
    } catch {
      setSearchNote("Place search is not available right now. Enter GPS coordinates instead.");
    } finally {
      setSearching(false);
    }
  };

  const chosen =
    assigned ??
    managers.filter((m) => site !== null && m.site_ids.includes(site.id)).map((m) => m.user_id);

  const save = async () => {
    const r = Number(radius);
    const acc = Number(accuracy);
    if (!code.trim() || !name.trim()) return void toast.error("Enter the site name and code.");
    if (!Number.isInteger(r) || r < MIN_RADIUS || r > MAX_RADIUS)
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
      <DialogContent
        className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl"
        // Opening must not pop up the phone keyboard over the map.
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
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
            <form
              role="search"
              className="grid grid-cols-[minmax(0,1fr)_auto] gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void runSearch();
              }}
            >
              <Input
                aria-label="Search the map"
                placeholder="Search address, area, place or 23.81, 90.41"
                className="h-11"
                value={query}
                maxLength={120}
                onChange={(e) => setQuery(e.target.value)}
              />
              <Button type="submit" variant="outline" className="h-11" disabled={searching}>
                <Search className="size-4" aria-hidden="true" />
                <span className="hidden sm:inline">{searching ? "Searching…" : "Search"}</span>
              </Button>
            </form>
            {searchNote ? (
              <p role="status" className="text-xs text-muted-foreground">
                {searchNote}
              </p>
            ) : null}
            {results ? (
              <ul aria-label="Search results" className="grid gap-1 rounded-md border bg-card p-1">
                {results.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      className="grid min-h-11 w-full rounded px-3 py-2 text-left text-sm hover:bg-muted"
                      onClick={() => show([r.latitude, r.longitude])}
                    >
                      <span className="truncate font-medium text-foreground">{r.name}</span>
                      <span className="truncate text-xs text-muted-foreground">{r.address}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {results ? (
              <p className="text-xs text-muted-foreground">
                Search by{" "}
                <a className="underline" href="https://www.geoapify.com/">
                  Geoapify
                </a>
                {" · Data © "}
                <a className="underline" href="https://www.openstreetmap.org/copyright">
                  OpenStreetMap contributors
                </a>
              </p>
            ) : null}
            <p className="text-sm font-medium">
              {mode === "circle"
                ? center
                  ? "Drag the centre to move it, or the white handle to resize"
                  : "Tap the map at the centre of the site"
                : polygon.length < 3
                  ? "Tap the map at each corner of the site, in order"
                  : "Drag a corner to reshape, the centre handle to move, or tap to add a corner"}
            </p>
            <MapPicker
              center={center}
              radius={Number(radius) || 200}
              mode={mode}
              polygon={polygon}
              position={
                here ? { point: [here.latitude, here.longitude], accuracy: here.accuracy } : null
              }
              pin={pin}
              focus={focus}
              onChange={(c) =>
                edit({
                  ...(c.center ? { center: c.center } : {}),
                  ...(c.radius !== undefined ? { radius: String(c.radius) } : {}),
                  ...(c.polygon ? { polygon: c.polygon } : {}),
                })
              }
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-10"
                disabled={gps.state.status === "locating"}
                onClick={() => {
                  if (here) goTo([here.latitude, here.longitude]);
                  follow.current = true;
                  locate();
                }}
              >
                <LocateFixed className="size-4" aria-hidden="true" /> My location
              </Button>
              {mode === "circle" && here ? (
                <Button
                  type="button"
                  variant="outline"
                  className="h-10"
                  onClick={() => edit({ center: [here.latitude, here.longitude] })}
                >
                  Use my location as centre
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                className="h-10"
                disabled={past.length === 0}
                onClick={undo}
              >
                <Undo2 className="size-4" aria-hidden="true" /> Undo
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-10"
                disabled={mode === "circle" ? center === null : polygon.length === 0}
                onClick={() => edit(mode === "circle" ? { center: null } : { polygon: [] })}
              >
                <RotateCcw className="size-4" aria-hidden="true" /> Redraw
              </Button>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              {mode === "circle"
                ? center
                  ? `Centre ${center[0].toFixed(5)}, ${center[1].toFixed(5)} · radius ${Number(radius) || 0} m`
                  : "No centre chosen yet"
                : `${polygon.length} ${polygon.length === 1 ? "corner" : "corners"}${polygon.length > 0 && polygon.length < 3 ? " — at least three are needed" : ""}`}
              {" · "}
              {gps.state.status === "error"
                ? gps.state.message
                : here
                  ? here.accuracy > 100
                    ? `Your location is only accurate to ${Math.round(here.accuracy)} m, so place the boundary by eye`
                    : `Your location is shown, accurate to ${Math.round(here.accuracy)} m`
                  : "Finding your location…"}
            </p>
          </div>
          {mode === "circle" ? (
            <Field label="Radius (metres)" htmlFor="site-radius">
              <Input
                id="site-radius"
                className="h-11"
                inputMode="numeric"
                value={radius}
                onChange={(e) => edit({ radius: e.target.value })}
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
