import { Camera, RefreshCw, SwitchCamera, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { compressFrame, type PhotoKind } from "@/lib/photo";

export interface CapturedPhoto {
  id: string;
  blob: Blob;
  url: string;
  extension: "webp" | "jpg";
  takenAt: number;
}

/** Live camera only: there is deliberately no way to pick an existing picture from the gallery. */
export function CameraCapture({
  kind,
  photos,
  max = 4,
  onAdd,
  onRemove,
}: {
  kind: PhotoKind;
  photos: CapturedPhoto[];
  max?: number;
  onAdd: (p: CapturedPhoto) => void;
  onRemove: (id: string) => void;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLive(false);
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This device or browser has no camera access.");
      return;
    }
    navigator.mediaDevices
      .getUserMedia({
        video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      })
      .then((s) => {
        if (cancelled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream.current = s;
        if (video.current) {
          video.current.srcObject = s;
          void video.current.play().catch(() => undefined);
        }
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
      stream.current?.getTracks().forEach((t) => t.stop());
      stream.current = null;
    };
  }, [facing, attempt]);

  const capture = useCallback(async () => {
    if (!video.current) return;
    setBusy(true);
    try {
      const shot = await compressFrame(video.current, kind);
      onAdd({
        id: crypto.randomUUID(),
        blob: shot.blob,
        url: URL.createObjectURL(shot.blob),
        extension: shot.extension,
        takenAt: Date.now(),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The photograph could not be taken.");
    } finally {
      setBusy(false);
    }
  }, [kind, onAdd]);

  return (
    <div className="grid gap-3">
      <div className="relative overflow-hidden rounded-md border bg-navy">
        <video
          ref={video}
          playsInline
          muted
          onLoadedData={() => setLive(true)}
          className="aspect-[4/3] max-h-[45dvh] w-full object-cover"
        />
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
        ) : null}
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
        <Button
          type="button"
          className="h-auto min-h-12 whitespace-normal px-3 py-3 text-base"
          disabled={!live || busy || error !== null || photos.length >= max}
          onClick={() => void capture()}
        >
          <Camera className="size-5" aria-hidden="true" />
          {busy ? "Saving…" : photos.length === 0 ? "Take photograph" : "Take another"}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-12"
          onClick={() => setFacing((f) => (f === "environment" ? "user" : "environment"))}
          aria-label="Switch camera"
          title="Switch camera"
        >
          <SwitchCamera className="size-5" aria-hidden="true" />
        </Button>
      </div>
      {photos.length > 0 ? (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {photos.map((p, i) => (
            <li key={p.id} className="relative overflow-hidden rounded-md border">
              <img
                src={p.url}
                alt={`Photograph ${i + 1}`}
                className="aspect-[4/3] w-full object-cover"
              />
              <div className="flex items-center justify-between gap-2 px-2 py-1 text-xs text-muted-foreground">
                <span>{Math.round(p.blob.size / 1024)} KB</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => onRemove(p.id)}
                  aria-label={`Remove photograph ${i + 1}`}
                  title="Remove photo"
                  className="size-9 text-destructive"
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
