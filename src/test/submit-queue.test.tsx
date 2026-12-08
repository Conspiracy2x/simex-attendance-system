import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SubmitQueueProvider, useSubmitQueue } from "@/components/site-office/submit-queue";
import { dhakaNow } from "@/lib/attendance-rules";
import {
  loadPendingJobs,
  savePendingJob,
  type SubmitJob,
  type SubmitJobInput,
} from "@/lib/attendance-queue";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  rpc: vi.fn(),
  upload: vi.fn(),
  lookup: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: mocks.session },
    rpc: mocks.rpc,
    storage: { from: () => ({ upload: mocks.upload }) },
    from: () => {
      const chain = { select: () => chain, eq: () => chain, maybeSingle: mocks.lookup };
      return chain;
    },
  },
}));
vi.mock("@/lib/site-office", () => ({
  friendlyError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  refreshAttendance: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

let current: ReturnType<typeof useSubmitQueue> | null = null;
function Consumer() {
  current = useSubmitQueue();
  return null;
}
function mount(owner = "manager") {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SubmitQueueProvider userId={owner}>
        <Consumer />
      </SubmitQueueProvider>
    </QueryClientProvider>,
  );
}
function queue() {
  if (!current) throw new Error("Queue not mounted");
  return current;
}
function input(): SubmitJobInput {
  return {
    id: "same-capture",
    siteId: "site",
    date: dhakaNow().date,
    teamId: null,
    mode: "qr",
    event: "morning_in",
    label: "QR scan",
    employeeIds: ["worker"],
    latitude: 23.81,
    longitude: 90.41,
    accuracy: 5,
    gpsTakenAt: Date.now(),
    photoWindowMin: 15,
    photos: [],
  };
}
function connection(online: boolean) {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: online });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  current = null;
  mocks.session.mockResolvedValue({ data: { session: { user: { id: "manager" } } } });
  mocks.rpc.mockResolvedValue({
    data: {
      recorded: 1,
      skipped: [],
      gps_verified: true,
      recorded_at: Math.floor(Date.now() / 1000),
    },
    error: null,
  });
  mocks.lookup.mockResolvedValue({ data: null, error: null });
  mocks.rpc.mockClear();
  mocks.upload.mockClear();
  mocks.lookup.mockClear();
  connection(false);
});
afterEach(() => {
  cleanup();
  connection(true);
  vi.unstubAllGlobals();
});

describe("Attendance background queue", () => {
  it("saves an offline scan, restores it, then reads back one server-confirmed result", async () => {
    const first = mount();
    await waitFor(() => expect(queue().ready).toBe(true));
    const capture = input();
    await act(async () => {
      expect(await queue().enqueue(capture)).toBe(true);
    });
    expect(queue().jobs[0]?.status).toBe("waiting");
    expect(mocks.rpc).not.toHaveBeenCalled();
    first.unmount();
    mount();
    await waitFor(() => expect(queue().jobs[0]?.id).toBe("same-capture"));
    await act(async () => {
      connection(true);
    });
    await waitFor(() => expect(queue().jobs[0]?.status).toBe("done"));
    expect(queue().jobs[0]?.result?.recorded).toBe(1);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "submit_attendance",
      expect.objectContaining({ _client_ref: "same-capture", _mode: "qr", _photo_paths: [] }),
    );
    await waitFor(async () => expect(await loadPendingJobs("manager")).toEqual([]));
  });
  it("does not submit expired offline evidence or silently update its location time", async () => {
    const capture = { ...input(), gpsTakenAt: Date.now() - 180000 };
    const saved: SubmitJob = {
      ...capture,
      status: "waiting",
      createdAt: Date.now() - 180000,
      uploaded: 0,
      error: null,
      result: null,
    };
    await savePendingJob("manager", saved);
    connection(true);
    mount();
    await waitFor(() => expect(queue().jobs[0]?.status).toBe("failed"));
    expect(queue().jobs[0]?.gpsTakenAt).toBe(capture.gpsTakenAt);
    expect(queue().jobs[0]?.result).toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("keeps a capture pending instead of submitting under a different signed-in person", async () => {
    mocks.session.mockResolvedValue({ data: { session: { user: { id: "another-manager" } } } });
    mount();
    await waitFor(() => expect(queue().ready).toBe(true));
    await act(async () => {
      await queue().enqueue(input());
      connection(true);
    });
    await waitFor(() => expect(mocks.session).toHaveBeenCalled());
    expect(queue().jobs[0]?.status).toBe("waiting");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("rejects a second enqueue of the same capture", async () => {
    mount();
    await waitFor(() => expect(queue().ready).toBe(true));
    const capture = input();
    await act(async () => {
      expect(await queue().enqueue(capture)).toBe(true);
      expect(await queue().enqueue(capture)).toBe(false);
    });
    expect(queue().jobs).toHaveLength(1);
  });
});
