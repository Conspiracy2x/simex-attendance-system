import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { locationVerdict, type Boundary, type LocationVerdict } from "@/lib/geo";

export interface GpsReading {
  latitude: number;
  longitude: number;
  accuracy: number;
  takenAt: number;
}
export type GpsState =
  | { status: "idle" }
  | { status: "locating" }
  | { status: "ready"; reading: GpsReading }
  | { status: "error"; message: string };

const OPTIONS: PositionOptions = { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 };
const UNSUPPORTED = "This device or browser cannot share its location.";
function toReading(pos: GeolocationPosition): GpsReading {
  return {
    latitude: pos.coords.latitude,
    longitude: pos.coords.longitude,
    accuracy: pos.coords.accuracy,
    takenAt: Date.now(),
  };
}
function explain(err: GeolocationPositionError): string {
  return err.code === err.PERMISSION_DENIED
    ? "Location permission is blocked. Allow location for this site in your browser settings, then try again."
    : err.code === err.TIMEOUT
      ? "Finding your location took too long. Move to open sky and try again."
      : "Your location is not available right now. Turn on location services and try again.";
}

/** Asks the device for a fresh position. Nothing is assumed when the device refuses or fails. */
export function useGps() {
  const [state, setState] = useState<GpsState>({ status: "idle" });
  const locate = useCallback(() => {
    if (!("geolocation" in navigator)) {
      setState({ status: "error", message: UNSUPPORTED });
      return;
    }
    setState({ status: "locating" });
    navigator.geolocation.getCurrentPosition(
      (pos) => setState({ status: "ready", reading: toReading(pos) }),
      (err) => setState({ status: "error", message: explain(err) }),
      OPTIONS,
    );
  }, []);
  return { state, locate };
}

export interface LocationGate extends LocationVerdict {
  state: GpsState;
  reading: GpsReading | null;
  /** Starts a new location check; used by the retry button. */
  locate: () => void;
}
/**
 * Keeps watching the device's position while an attendance screen is open, and says whether
 * attendance may be recorded right now. It turns invalid as soon as the manager leaves the
 * boundary, the reading becomes too rough or too old, or the device stops sharing its location.
 */
export function useLocationGate(site: Boundary): LocationGate {
  const [state, setState] = useState<GpsState>({ status: "idle" });
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [attempt, setAttempt] = useState(0);
  const hasReading = useRef(false);
  useEffect(() => {
    if (!("geolocation" in navigator)) {
      setState({ status: "error", message: UNSUPPORTED });
      return;
    }
    const geo = navigator.geolocation;
    hasReading.current = false;
    setState({ status: "locating" });
    const accept = (pos: GeolocationPosition) => {
      hasReading.current = true;
      setNowMs(Date.now());
      setState({ status: "ready", reading: toReading(pos) });
    };
    const watch = geo.watchPosition(
      accept,
      (err) => setState({ status: "error", message: explain(err) }),
      OPTIONS,
    );
    // A phone that is standing still may stop reporting, so a fresh reading is also requested regularly.
    const refresh = setInterval(
      () =>
        geo.getCurrentPosition(
          accept,
          (err) => {
            if (err.code === err.PERMISSION_DENIED || !hasReading.current)
              setState({ status: "error", message: explain(err) });
          },
          OPTIONS,
        ),
      30000,
    );
    const tick = setInterval(() => setNowMs(Date.now()), 10000);
    return () => {
      geo.clearWatch(watch);
      clearInterval(refresh);
      clearInterval(tick);
    };
  }, [attempt]);
  const locate = useCallback(() => setAttempt((a) => a + 1), []);
  return useMemo(() => {
    const reading = state.status === "ready" ? state.reading : null;
    const verdict = locationVerdict(site, reading, nowMs);
    const message =
      verdict.problem === "no_reading"
        ? state.status === "error"
          ? state.message
          : "Finding your position. Keep the phone still under open sky."
        : verdict.message;
    return { ...verdict, message, state, reading, locate };
  }, [site, state, nowMs, locate]);
}
