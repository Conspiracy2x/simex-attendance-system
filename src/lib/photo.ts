// Attendance photographs are shrunk on the device before upload; the original never leaves it.
export type PhotoKind = "group" | "individual";
export const PHOTO_LIMITS: Record<PhotoKind, { longest: number; maxBytes: number }> = {
  group: { longest: 1600, maxBytes: 200 * 1024 },
  individual: { longest: 800, maxBytes: 80 * 1024 },
};

export function scaledSize(
  width: number,
  height: number,
  longest: number,
): { width: number; height: number } {
  const scale = Math.min(1, longest / Math.max(width, height, 1));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export interface CompressedPhoto {
  blob: Blob;
  width: number;
  height: number;
  extension: "webp" | "jpg";
}

function encode(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** Draws the current camera frame, scales it down and encodes WebP (JPEG where WebP is unsupported). */
export async function compressFrame(
  video: HTMLVideoElement,
  kind: PhotoKind,
): Promise<CompressedPhoto> {
  const limit = PHOTO_LIMITS[kind];
  if (!video.videoWidth || !video.videoHeight) throw new Error("The camera is not ready yet.");
  const size = scaledSize(video.videoWidth, video.videoHeight, limit.longest);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This device cannot process photographs.");
  ctx.drawImage(video, 0, 0, size.width, size.height);
  let best: Blob | null = null;
  let type = "image/webp";
  for (const q of [0.8, 0.7, 0.6, 0.5, 0.4, 0.3]) {
    let blob = await encode(canvas, type, q);
    if (blob && blob.type !== type) {
      type = "image/jpeg";
      blob = await encode(canvas, type, q);
    }
    if (!blob) continue;
    best = blob;
    if (blob.size <= limit.maxBytes) break;
  }
  if (!best) throw new Error("The photograph could not be prepared.");
  return {
    blob: best,
    width: size.width,
    height: size.height,
    extension: best.type === "image/webp" ? "webp" : "jpg",
  };
}
