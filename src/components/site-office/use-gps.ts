import { useCallback, useState } from "react";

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

/** Asks the device for a fresh position. Nothing is assumed when the device refuses or fails. */
export function useGps() {
  const [state, setState] = useState<GpsState>({ status: "idle" });
  const locate = useCallback(() => {
    if (!("geolocation" in navigator)) {
      setState({ status: "error", message: "This device or browser cannot share its location." });
      return;
    }
    setState({ status: "locating" });
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        setState({
          status: "ready",
          reading: {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            takenAt: Date.now(),
          },
        }),
      (err) =>
        setState({
          status: "error",
          message:
            err.code === err.PERMISSION_DENIED
              ? "Location permission is blocked. Allow location for this site in your browser settings, then try again."
              : err.code === err.TIMEOUT
                ? "Finding your location took too long. Move to open sky and try again."
                : "Your location is not available right now. Turn on location services and try again.",
        }),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    );
  }, []);
  return { state, locate };
}
