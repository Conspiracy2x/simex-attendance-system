// Site boundary checks. The server repeats these when attendance is submitted; the
// screen uses them to tell the manager early whether they are inside the site.
export type LatLng = [number, number];

export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function pointInPolygon(lat: number, lng: number, polygon: readonly LatLng[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (!a || !b) continue;
    if (a[0] > lat !== b[0] > lat && lng < ((b[1] - a[1]) * (lat - a[0])) / (b[0] - a[0]) + a[1])
      inside = !inside;
  }
  return inside;
}

export function parsePolygon(raw: unknown): LatLng[] {
  if (!Array.isArray(raw)) return [];
  const out: LatLng[] = [];
  for (const p of raw)
    if (Array.isArray(p) && typeof p[0] === "number" && typeof p[1] === "number")
      out.push([p[0], p[1]]);
  return out;
}

export interface Boundary {
  latitude: number | null;
  longitude: number | null;
  boundary_type: string;
  radius_m: number;
  polygon: unknown;
  max_gps_accuracy_m: number;
}
export interface BoundaryCheck {
  configured: boolean;
  inside: boolean;
  accurate: boolean;
  distance: number | null;
  ok: boolean;
}
export function checkBoundary(
  site: Boundary,
  lat: number,
  lng: number,
  accuracy: number | null,
): BoundaryCheck {
  if (site.latitude === null || site.longitude === null)
    return { configured: false, inside: false, accurate: false, distance: null, ok: false };
  const distance = distanceMeters(site.latitude, site.longitude, lat, lng);
  const inside =
    site.boundary_type === "polygon"
      ? pointInPolygon(lat, lng, parsePolygon(site.polygon))
      : distance <= site.radius_m;
  const accurate = accuracy !== null && accuracy <= site.max_gps_accuracy_m;
  return { configured: true, inside, accurate, distance, ok: inside && accurate };
}
