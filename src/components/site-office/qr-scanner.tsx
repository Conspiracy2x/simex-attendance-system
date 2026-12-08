import { RefreshCw, SwitchCamera } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

interface Detector {
  detect: (source: HTMLVideoElement) => Promise<{ rawValue: string }[]>;
}
type DetectorClass = new (options: { formats: string[] }) => Detector;
type Decode = (video: HTMLVideoElement) => Promise<string | null>;

/** Uses the phone's built-in QR reader when it has one, otherwise reads the picture in the page. */
async function createDecoder(): Promise<Decode> {
  const Native = (window as unknown as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  if (Native) {
    try {
      const detector = new Native({ formats: ["qr_code"] });
      return async (video) => (await detector.detect(video))[0]?.rawValue ?? null;
    } catch {
      /* fall through to the in-page reader */
    }
  }
  const mod = await import("jsqr");
  const jsQR = ((mod as unknown as { default?: typeof mod.default }).default ??
    mod) as typeof mod.default;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  return async (video) => {
    if (!ctx || video.videoWidth === 0) return null;
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.round(video.videoWidth * scale);
    const h = Math.round(video.videoHeight * scale);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.drawImage(video, 0, 0, w, h);
    const frame = ctx.getImageData(0, 0, w, h);
    return jsQR(frame.data, w, h, { inversionAttempts: "dontInvert" })?.data ?? null;
  };
}

/**
 * A camera that stays on and reports every QR code it sees. It never stops after a scan;
 * the caller decides what a repeated code means.
 */
export function QrScanner({
  active,
  onScan,
  onStateChange,
  children,
}: {
  /** When false the camera stays on but codes are ignored. */
  active: boolean;
  onScan: (text: string) => void;
  onStateChange?: (state: "starting" | "ready" | "error") => void;
  /** Shown over the picture, for example why scanning is blocked. */
  children?: ReactNode;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const scan = useRef(onScan);
  scan.current = onScan;
  const on = useRef(active);
  on.current = active;
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    onStateChange?.(error ? "error" : live ? "ready" : "starting");
  }, [error, live, onStateChange]);

  useEffect(() => {
    let cancelled = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    setLive(false);
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This device or browser has no camera access.");
      return;
    }
    const loop = (decode: Decode) => {
      const step = async () => {
        if (cancelled) return;
        const el = video.current;
        if (el && on.current && el.readyState >= 2 && !document.hidden) {
          try {
            const text = await decode(el);
            if (text && !cancelled) scan.current(text);
          } catch {
            /* a frame that cannot be read is skipped */
          }
        }
        timer = setTimeout(() => void step(), 120);
      };
      void step();
    };
    Promise.all([
      navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      }),
      createDecoder(),
    ])
      .then(([s, decode]) => {
        if (cancelled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        if (video.current) {
          video.current.srcObject = s;
          void video.current.play().catch(() => undefined);
        }
        loop(decode);
      })
      .catch((e: unknown) => {
        const name = e instanceof DOMException ? e.name : "";
        setError(
          name === "NotAllowedError"
            ? "Camera permission is blocked. Allow the camera for this site in your browser settings, then try again."
            : name === "NotFoundError"
              ? "No camera was found on this device."
              : "The camera could not be started. Close other apps using it and try again.",
        );
      });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [facing, attempt]);

  return (
    <div className="relative overflow-hidden rounded-lg border bg-navy">
      <video
        ref={video}
        playsInline
        muted
        onLoadedData={() => setLive(true)}
        className="aspect-square max-h-[46dvh] w-full object-cover sm:aspect-[4/3]"
      />
      {live && !error && active ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-[14%] rounded-lg border-2 border-navy-foreground/80"
        />
      ) : null}
      {!error ? children : null}
      {error ? (
        <div
          role="alert"
          className="relative grid gap-3 bg-card p-4 text-center text-sm text-foreground"
        >
          <p>{error}</p>
          <Button
            type="button"
            variant="outline"
            className="mx-auto h-11"
            onClick={() => setAttempt((a) => a + 1)}
          >
            <RefreshCw className="size-4" aria-hidden="true" /> Try the camera again
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          variant="secondary"
          size="icon"
          className="absolute right-2 top-2 size-11"
          onClick={() => setFacing((f) => (f === "environment" ? "user" : "environment"))}
          aria-label="Switch camera"
          title="Switch camera"
        >
          <SwitchCamera className="size-5" aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
