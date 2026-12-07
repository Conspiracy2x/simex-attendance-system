import "leaflet/dist/leaflet.css";
import type * as Leaflet from "leaflet";
import { useEffect, useRef, useState } from "react";

import { distanceMeters, type LatLng } from "@/lib/geo";

export interface BoundaryChange {
  center?: LatLng;
  radius?: number;
  polygon?: LatLng[];
}
interface Props {
  center: LatLng | null;
  radius: number;
  mode: "circle" | "polygon";
  polygon: LatLng[];
  /** Where the person is standing, when known, with the reading's accuracy in metres. */
  position?: { point: LatLng; accuracy: number } | null;
  /** A searched place to mark on the map. */
  pin?: LatLng | null;
  /** Moves the map here; change `key` to move again to the same point. */
  focus?: { point: LatLng; key: number } | null;
  /** When given, the boundary can be drawn, dragged and resized. */
  onChange?: (change: BoundaryChange) => void;
  className?: string;
}
const DHAKA: LatLng = [23.8103, 90.4125];
const BRAND = "#F26A21";
const NAVY = "#101B3D";
export const MIN_RADIUS = 20;
export const MAX_RADIUS = 5000;

const dot = (size: number, fill: string, ring: string, label = "") =>
  `<span style="display:grid;place-items:center;width:${size}px;height:${size}px;border-radius:50%;background:${fill};border:3px solid ${ring};box-shadow:0 1px 4px rgba(0,0,0,.45);color:#fff;font:700 13px/1 sans-serif">${label}</span>`;
/** The point `metres` east of a centre, where the circle's resize handle sits. */
const eastOf = (c: LatLng, metres: number): LatLng => [
  c[0],
  c[1] + metres / (111320 * Math.max(0.01, Math.cos((c[0] * Math.PI) / 180))),
];
const middleOf = (points: readonly LatLng[]): LatLng => [
  points.reduce((a, p) => a + p[0], 0) / points.length,
  points.reduce((a, p) => a + p[1], 0) / points.length,
];

/**
 * A map that shows a site boundary. With onChange it becomes an editor: tap to place the
 * centre or add corners, drag the handles to move, resize or reshape.
 */
export function MapPicker({
  center,
  radius,
  mode,
  polygon,
  position = null,
  pin = null,
  focus = null,
  onChange,
  className,
}: Props) {
  const holder = useRef<HTMLDivElement | null>(null);
  const change = useRef(onChange);
  change.current = onChange;
  const shape = useRef({ mode, center, polygon });
  shape.current = { mode, center, polygon };
  const [ready, setReady] = useState<{
    L: typeof Leaflet;
    map: Leaflet.Map;
    layer: Leaflet.LayerGroup;
    marks: Leaflet.LayerGroup;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const editable = onChange !== undefined;

  useEffect(() => {
    let map: Leaflet.Map | null = null;
    let cancelled = false;
    void import("leaflet")
      .then((mod) => {
        if (cancelled || !holder.current) return;
        const L = ((mod as unknown as { default?: typeof Leaflet }).default ??
          mod) as typeof Leaflet;
        map = L.map(holder.current, { zoomControl: true });
        // Open on the saved boundary so it is fully visible when a site is edited.
        if (mode === "polygon" && polygon.length >= 2)
          map.fitBounds(L.latLngBounds(polygon).pad(0.4), { maxZoom: 18 });
        else if (center)
          map.fitBounds(L.latLng(center).toBounds(Math.max(radius, 40) * 2.6), { maxZoom: 18 });
        else map.setView(polygon[0] ?? DHAKA, polygon[0] ? 17 : 12);
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: "© OpenStreetMap contributors",
        }).addTo(map);
        map.on("click", (e) => {
          const point: LatLng = [e.latlng.lat, e.latlng.lng];
          const cur = shape.current;
          if (cur.mode === "circle") change.current?.({ center: point });
          else change.current?.({ polygon: [...cur.polygon, point] });
        });
        setReady({ L, map, layer: L.layerGroup().addTo(map), marks: L.layerGroup().addTo(map) });
      })
      .catch(() => setFailed(true));
    return () => {
      cancelled = true;
      map?.remove();
    };
    // The map is created once; later changes are drawn by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The boundary and its handles.
  useEffect(() => {
    if (!ready) return;
    const { L, layer } = ready;
    layer.clearLayers();
    const handle = (at: LatLng, html: string, size: number, title: string) =>
      L.marker(at, {
        draggable: true,
        title,
        icon: L.divIcon({
          className: "",
          html,
          iconSize: [size, size],
          iconAnchor: [size / 2, size / 2],
        }),
      }).addTo(layer);
    const at = (m: Leaflet.Marker): LatLng => [m.getLatLng().lat, m.getLatLng().lng];

    if (mode === "circle" && center) {
      const circle = L.circle(center, { radius, color: BRAND, fillOpacity: 0.15 }).addTo(layer);
      if (!editable) {
        L.circleMarker(center, { radius: 5, color: BRAND, fillOpacity: 1 }).addTo(layer);
        return;
      }
      const mid = handle(center, dot(30, BRAND, "#fff", "✥"), 30, "Drag to move the site centre");
      const edge = handle(eastOf(center, radius), dot(26, "#fff", BRAND), 26, "Drag to resize");
      const size = (c: LatLng) =>
        Math.min(
          MAX_RADIUS,
          Math.max(MIN_RADIUS, Math.round(distanceMeters(c[0], c[1], ...at(edge)))),
        );
      mid.on("drag", () => {
        circle.setLatLng(mid.getLatLng());
        edge.setLatLng(eastOf(at(mid), radius));
      });
      mid.on("dragend", () => change.current?.({ center: at(mid) }));
      edge.on("drag", () => circle.setRadius(size(center)));
      edge.on("dragend", () => change.current?.({ radius: size(center) }));
    }
    if (mode === "polygon") {
      const line =
        polygon.length >= 3
          ? L.polygon(polygon, { color: BRAND, fillOpacity: 0.15 }).addTo(layer)
          : polygon.length === 2
            ? L.polyline(polygon, { color: BRAND }).addTo(layer)
            : null;
      if (!editable) {
        for (const p of polygon)
          L.circleMarker(p, { radius: 4, color: BRAND, fillOpacity: 1 }).addTo(layer);
        return;
      }
      const corners = polygon.map((p, i) =>
        handle(p, dot(26, "#fff", BRAND, ""), 26, `Corner ${i + 1}: drag to reshape`),
      );
      const current = () => corners.map(at);
      corners.forEach((m) => {
        m.on("drag", () => line?.setLatLngs(current()));
        m.on("dragend", () => change.current?.({ polygon: current() }));
      });
      if (polygon.length >= 3) {
        const start = middleOf(polygon);
        const mover = handle(
          start,
          dot(30, BRAND, "#fff", "✥"),
          30,
          "Drag to move the whole shape",
        );
        const shifted = (): LatLng[] => {
          const now = at(mover);
          return polygon.map((p) => [p[0] + now[0] - start[0], p[1] + now[1] - start[1]]);
        };
        mover.on("drag", () => {
          const next = shifted();
          line?.setLatLngs(next);
          corners.forEach((m, i) => {
            const p = next[i];
            if (p) m.setLatLng(p);
          });
        });
        mover.on("dragend", () => change.current?.({ polygon: shifted() }));
      }
    }
  }, [ready, center, radius, mode, polygon, editable]);

  // Where the person is standing, and the searched place.
  useEffect(() => {
    if (!ready) return;
    const { L, marks } = ready;
    marks.clearLayers();
    if (position) {
      L.circle(position.point, {
        radius: position.accuracy,
        color: NAVY,
        weight: 1,
        fillOpacity: 0.08,
        interactive: false,
      }).addTo(marks);
      L.marker(position.point, {
        interactive: true,
        keyboard: false,
        icon: L.divIcon({
          className: "",
          html: dot(18, NAVY, "#fff"),
          iconSize: [18, 18],
          iconAnchor: [9, 9],
        }),
      })
        .addTo(marks)
        .bindTooltip("You are here");
    }
    if (pin)
      L.circleMarker(pin, { radius: 8, color: NAVY, fillColor: "#fff", fillOpacity: 1 })
        .addTo(marks)
        .bindTooltip("Search result");
  }, [ready, position, pin]);

  useEffect(() => {
    if (!ready || !focus) return;
    ready.map.setView(focus.point, Math.max(ready.map.getZoom(), 17));
  }, [ready, focus]);

  return (
    <div className={className}>
      <div
        ref={holder}
        className="isolate z-0 h-[min(22rem,52dvh)] w-full overflow-hidden rounded-md border bg-muted"
      />
      {failed ? (
        <p className="mt-2 text-sm text-destructive">
          The map could not be loaded. Check your internet connection.
        </p>
      ) : null}
    </div>
  );
}
