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
/** A site can verify location only with a centre and, for a drawn shape, at least three corners. */
export function hasBoundary(site: Boundary): boolean {
  if (site.latitude === null || site.longitude === null) return false;
  return site.boundary_type !== "polygon" || parsePolygon(site.polygon).length >= 3;
}
export function checkBoundary(
  site: Boundary,
  lat: number,
  lng: number,
  accuracy: number | null,
): BoundaryCheck {
  if (site.latitude === null || site.longitude === null || !hasBoundary(site))
    return { configured: false, inside: false, accurate: false, distance: null, ok: false };
  const distance = distanceMeters(site.latitude, site.longitude, lat, lng);
  const inside =
    site.boundary_type === "polygon"
      ? pointInPolygon(lat, lng, parsePolygon(site.polygon))
      : distance <= site.radius_m;
  const accurate = accuracy !== null && accuracy <= site.max_gps_accuracy_m;
  return { configured: true, inside, accurate, distance, ok: inside && accurate };
}

/** A location reading older than this cannot be used to record attendance. */
export const GPS_FRESH_MS = 2 * 60 * 1000;
export interface LocationReading {
  latitude: number;
  longitude: number;
  accuracy: number;
  takenAt: number;
}
export type LocationProblem = "no_boundary" | "no_reading" | "stale" | "inaccurate" | "outside";
export interface LocationVerdict {
  ok: boolean;
  problem: LocationProblem | null;
  /** Why attendance is blocked, in words for the manager; empty when it is allowed. */
  message: string;
  check: BoundaryCheck | null;
}
/**
 * Whether attendance may be recorded right now. Every method uses this, and the server
 * repeats the same checks on each submission.
 */
export function locationVerdict(
  site: Boundary,
  reading: LocationReading | null,
  nowMs: number,
): LocationVerdict {
  if (!hasBoundary(site))
    return {
      ok: false,
      problem: "no_boundary",
      message:
        "This site has no valid location boundary yet. An Admin must set it under Sites before attendance can be recorded.",
      check: null,
    };
  if (!reading)
    return {
      ok: false,
      problem: "no_reading",
      message: "Your location has not been found yet. Attendance cannot be recorded without it.",
      check: null,
    };
  const check = checkBoundary(site, reading.latitude, reading.longitude, reading.accuracy);
  if (nowMs - reading.takenAt > GPS_FRESH_MS)
    return {
      ok: false,
      problem: "stale",
      message: "Your location reading is out of date. Check your location again.",
      check,
    };
  if (!check.accurate)
    return {
      ok: false,
      problem: "inaccurate",
      message: `Your location is only accurate to ${Math.round(reading.accuracy)} m; this site needs ${site.max_gps_accuracy_m} m or better. Move to open sky and check again.`,
      check,
    };
  if (!check.inside)
    return {
      ok: false,
      problem: "outside",
      message: `You are outside the site boundary (about ${Math.round(check.distance ?? 0)} m from the site centre). Attendance can only be recorded inside the site.`,
      check,
    };
  return { ok: true, problem: null, message: "", check };
}

/** Reads "23.81, 90.41" style coordinates typed into the map search. */
export function parseCoordinates(text: string): LatLng | null {
  const m = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lat, lng] : null;
}
