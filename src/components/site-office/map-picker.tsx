import "leaflet/dist/leaflet.css";
import type * as Leaflet from "leaflet";
import { useEffect, useRef, useState } from "react";

import type { LatLng } from "@/lib/geo";

interface Props {
  center: LatLng | null;
  radius: number;
  mode: "circle" | "polygon";
  polygon: LatLng[];
  /** Where the person is standing, when known. */
  position?: LatLng | null;
  onPick?: (point: LatLng) => void;
  className?: string;
}
const DHAKA: LatLng = [23.8103, 90.4125];

/** A map that shows a site boundary and, when onPick is given, reports where it was tapped. */
export function MapPicker({
  center,
  radius,
  mode,
  polygon,
  position = null,
  onPick,
  className,
}: Props) {
  const holder = useRef<HTMLDivElement | null>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  const [ready, setReady] = useState<{
    L: typeof Leaflet;
    map: Leaflet.Map;
    layer: Leaflet.LayerGroup;
  } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let map: Leaflet.Map | null = null;
    let cancelled = false;
    void import("leaflet")
      .then((mod) => {
        if (cancelled || !holder.current) return;
        const L = ((mod as unknown as { default?: typeof Leaflet }).default ??
          mod) as typeof Leaflet;
        map = L.map(holder.current).setView(
          center ?? polygon[0] ?? DHAKA,
          center || polygon[0] ? 16 : 12,
        );
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: "© OpenStreetMap contributors",
        }).addTo(map);
        map.on("click", (e) => pick.current?.([e.latlng.lat, e.latlng.lng]));
        setReady({ L, map, layer: L.layerGroup().addTo(map) });
      })
      .catch(() => setFailed(true));
    return () => {
      cancelled = true;
      map?.remove();
    };
    // The map is created once; later changes are drawn by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ready) return;
    const { L, layer, map } = ready;
    layer.clearLayers();
    const brand = "#F26A21";
    if (mode === "circle" && center) {
      L.circle(center, { radius, color: brand, fillOpacity: 0.15 }).addTo(layer);
      L.circleMarker(center, { radius: 5, color: brand, fillOpacity: 1 }).addTo(layer);
    }
    if (mode === "polygon") {
      if (polygon.length >= 3) L.polygon(polygon, { color: brand, fillOpacity: 0.15 }).addTo(layer);
      else if (polygon.length === 2) L.polyline(polygon, { color: brand }).addTo(layer);
      for (const p of polygon)
        L.circleMarker(p, { radius: 4, color: brand, fillOpacity: 1 }).addTo(layer);
    }
    if (position)
      L.circleMarker(position, { radius: 7, color: "#101B3D", fillOpacity: 1 })
        .addTo(layer)
        .bindTooltip("You are here");
    const focus = position ?? center ?? polygon[polygon.length - 1];
    if (focus && !map.getBounds().contains(focus)) map.setView(focus, Math.max(map.getZoom(), 16));
  }, [ready, center, radius, mode, polygon, position]);

  return (
    <div className={className}>
      <div
        ref={holder}
        className="isolate z-0 h-64 w-full overflow-hidden rounded-md border bg-muted"
      />
      {failed ? (
        <p className="mt-2 text-sm text-destructive">
          The map could not be loaded. Check your internet connection.
        </p>
      ) : null}
    </div>
  );
}
