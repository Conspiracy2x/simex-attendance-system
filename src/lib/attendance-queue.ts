import type { CapturedPhoto } from "@/components/site-office/camera-capture";
import { dhakaNow, type EventType } from "./attendance-rules";
import { nextWorkDate } from "./site-shifts";
import { GPS_FRESH_MS } from "./geo";

export interface SubmitResult {
  recorded: number;
  skipped: { employee_id: string; reason: string }[];
  gps_verified: boolean;
  recordedAt?: number;
}
export interface SubmitJobInput {
  shiftType?: "day" | "night";
  id: string;
  siteId: string;
  date: string;
  teamId: string | null;
  mode: "team" | "custom" | "individual" | "qr";
  event: EventType;
  label: string;
  employeeIds: string[];
  latitude: number;
  longitude: number;
  accuracy: number;
  gpsTakenAt: number;
  photoWindowMin: number;
  photos: CapturedPhoto[];
}
export interface SubmitJob extends SubmitJobInput {
  status: "waiting" | "sending" | "done" | "failed";
  createdAt: number;
  uploaded: number;
  error: string | null;
  result: SubmitResult | null;
}

/** Never replace old evidence with a new timestamp when a device reconnects. */
export function queueEvidenceError(job: SubmitJobInput, now: number): string | null {
  const today = dhakaNow(new Date(now)).date;
  if (job.date !== today && !(job.shiftType === "night" && job.date === nextWorkDate(today, -1)))
    return "This capture belongs to an earlier day. Record it again or request an attendance correction.";
  if (
    !Number.isFinite(job.gpsTakenAt) ||
    now < job.gpsTakenAt ||
    now - job.gpsTakenAt > GPS_FRESH_MS
  )
    return "The saved location is out of date. Record this attendance again with a fresh location; the old capture has not been recorded.";
  if (job.photos.some((p) => now < p.takenAt || now - p.takenAt > job.photoWindowMin * 60000))
    return "The saved photograph is too old. Take a new photograph and record this attendance again.";
  return null;
}

export function gpsAgeSeconds(job: Pick<SubmitJobInput, "gpsTakenAt">, now: number): number {
  return Math.max(0, Math.ceil((now - job.gpsTakenAt) / 1000));
}

type StoredJob = Omit<SubmitJob, "photos"> & {
  ownerId: string;
  photos: Omit<CapturedPhoto, "url">[];
};
const DB_NAME = "simex-attendance-pending";
const STORE = "jobs";

function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: ["ownerId", "id"] });
      store.createIndex("ownerId", "ownerId");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(new Error("Device storage is busy. Close other SIMEX tabs and try again."));
  });
}

export async function savePendingJob(ownerId: string, job: SubmitJob): Promise<void> {
  if (!ownerId) throw new Error("Sign in before saving attendance.");
  const db = await openStore();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const stored: StoredJob = {
        ...job,
        ownerId,
        photos: job.photos.map(({ url: _url, ...photo }) => photo),
      };
      tx.objectStore(STORE).put(stored);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("Device storage could not save attendance."));
    });
  } finally {
    db.close();
  }
}

export async function loadPendingJobs(ownerId: string): Promise<SubmitJob[]> {
  const db = await openStore();
  try {
    const rows = await new Promise<StoredJob[]>((resolve, reject) => {
      const request = db
        .transaction(STORE, "readonly")
        .objectStore(STORE)
        .index("ownerId")
        .getAll(ownerId);
      request.onsuccess = () => resolve(request.result as StoredJob[]);
      request.onerror = () => reject(request.error);
    });
    return rows
      .map(({ ownerId: _ownerId, ...job }) => ({
        ...job,
        status: job.status === "sending" ? "waiting" : job.status,
        photos: job.photos.map((photo) => ({ ...photo, url: URL.createObjectURL(photo.blob) })),
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  } finally {
    db.close();
  }
}

export async function deletePendingJob(ownerId: string, id: string): Promise<void> {
  const db = await openStore();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete([ownerId, id]);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
