import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { Blob as NodeBlob } from "node:buffer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deletePendingJob,
  gpsAgeSeconds,
  loadPendingJobs,
  queueEvidenceError,
  savePendingJob,
  type SubmitJob,
} from "@/lib/attendance-queue";
import { GPS_FRESH_MS } from "@/lib/geo";

const now = new Date("2026-12-08T04:00:00Z").getTime();
function job(id = "capture"): SubmitJob {
  return {
    id,
    siteId: "site",
    date: "2026-12-08",
    teamId: null,
    mode: "qr",
    event: "morning_in",
    label: "QR scan",
    employeeIds: ["worker"],
    latitude: 23.81,
    longitude: 90.41,
    accuracy: 5,
    gpsTakenAt: now,
    photoWindowMin: 15,
    photos: [],
    status: "waiting",
    createdAt: now,
    uploaded: 0,
    error: null,
    result: null,
  };
}

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:restored"), revokeObjectURL: vi.fn() });
});

describe("Provisional device captures", () => {
  it("keeps a scan pending rather than recorded after reloading", async () => {
    await savePendingJob("manager", job());
    const [restored] = await loadPendingJobs("manager");
    expect(restored?.status).toBe("waiting");
    expect(restored?.result).toBeNull();
    expect(restored?.gpsTakenAt).toBe(now);
    expect(restored?.employeeIds).toEqual(["worker"]);
  });
  it("does not give another account the manager's captures", async () => {
    await savePendingJob("manager", job());
    expect(await loadPendingJobs("another-manager")).toEqual([]);
  });
  it("keeps photo bytes and their original capture time, not an expired URL", async () => {
    const input = job();
    input.photos = [
      {
        id: "photo",
        blob: new Blob(["camera evidence"], { type: "image/webp" }),
        url: "blob:old",
        extension: "webp",
        takenAt: now - 1000,
      },
    ];
    await savePendingJob("manager", input);
    const [restored] = await loadPendingJobs("manager");
    const photo = restored?.photos[0];
    expect(photo?.blob.size).toBe(input.photos[0]?.blob.size);
    expect(photo?.takenAt).toBe(now - 1000);
    expect(photo?.url).toBe("blob:restored");
  });
  it("restores interrupted sending as pending with the same duplicate guard", async () => {
    await savePendingJob("manager", { ...job(), status: "sending" });
    const [restored] = await loadPendingJobs("manager");
    expect(restored?.status).toBe("waiting");
    expect(restored?.id).toBe("capture");
  });
  it("removes only the capture the manager discards", async () => {
    await savePendingJob("manager", job("one"));
    await savePendingJob("manager", job("two"));
    await deletePendingJob("manager", "one");
    expect((await loadPendingJobs("manager")).map((j) => j.id)).toEqual(["two"]);
  });
  it("refuses expired location evidence instead of refreshing its time", () => {
    const input = job();
    expect(queueEvidenceError(input, now)).toBeNull();
    expect(queueEvidenceError(input, now + GPS_FRESH_MS + 1)).not.toBeNull();
    expect(gpsAgeSeconds(input, now + 180000)).toBe(180);
    expect(input.gpsTakenAt).toBe(now);
  });
  it("does not send a previous day's capture as today's attendance", () => {
    expect(queueEvidenceError({ ...job(), date: "2026-12-07" }, now)).not.toBeNull();
  });
  it("refuses an old photo even when location is fresh", () => {
    const input = job();
    input.photos = [
      {
        id: "photo",
        blob: new Blob(),
        url: "blob:test",
        extension: "webp",
        takenAt: now - 16 * 60000,
      },
    ];
    expect(queueEvidenceError(input, now)).not.toBeNull();
  });
});
