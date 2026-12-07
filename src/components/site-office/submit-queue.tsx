import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { EVENT_LABELS, type EventType } from "@/lib/attendance-rules";
import { friendlyError, refreshAttendance } from "@/lib/site-office";
import type { CapturedPhoto } from "./camera-capture";

export interface SubmitResult {
  recorded: number;
  skipped: { employee_id: string; reason: string }[];
  gps_verified: boolean;
}
export interface SubmitJobInput {
  /** Also the server's duplicate guard: sending the same job twice records it once. */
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
  /** When the device took the location reading; the server refuses readings that are too old. */
  gpsTakenAt: number;
  photos: CapturedPhoto[];
}
export interface SubmitJob extends SubmitJobInput {
  status: "sending" | "done" | "failed";
  createdAt: number;
  uploaded: number;
  error: string | null;
  result: SubmitResult | null;
}
interface QueueValue {
  jobs: SubmitJob[];
  enqueue: (job: SubmitJobInput) => void;
  retry: (id: string) => void;
  dismiss: (id: string) => void;
}
const Ctx = createContext<QueueValue | null>(null);

/**
 * Sends attendance in the background: photographs upload side by side and the manager can
 * start the next group straight away. Nothing is recorded until the server accepts it.
 */
export function SubmitQueueProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [jobs, setJobs] = useState<SubmitJob[]>([]);
  const sent = useRef(new Map<string, Set<string>>());
  // QR scans arrive many per minute: the lists are read again once the burst settles, not per scan.
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshSoon = useCallback(() => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => void refreshAttendance(queryClient), 1500);
  }, [queryClient]);
  useEffect(
    () => () => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    },
    [],
  );
  const patch = useCallback(
    (id: string, change: Partial<SubmitJob>) =>
      setJobs((cur) => cur.map((j) => (j.id === id ? { ...j, ...change } : j))),
    [],
  );

  const run = useCallback(
    async (job: SubmitJobInput) => {
      const done = sent.current.get(job.id) ?? new Set<string>();
      sent.current.set(job.id, done);
      const quiet = job.mode === "qr";
      const pathOf = (p: CapturedPhoto, i: number) =>
        `${job.siteId}/${job.date}/${job.id}/${i + 1}-${p.id.slice(0, 8)}.${p.extension}`;
      const uploads = await Promise.all(
        job.photos.map(async (p, i) => {
          if (done.has(p.id)) return true;
          for (let attempt = 0; attempt < 3; attempt++) {
            const { error } = await supabase.storage
              .from("attendance-photos")
              .upload(pathOf(p, i), p.blob, { contentType: p.blob.type, upsert: false });
            if (!error || /exists|duplicate/i.test(error.message)) {
              done.add(p.id);
              patch(job.id, { uploaded: done.size });
              return true;
            }
            await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          }
          return false;
        }),
      );
      if (uploads.includes(false)) {
        patch(job.id, {
          status: "failed",
          error:
            "A photograph could not be uploaded. Check your connection and retry; photographs already sent are not sent twice.",
        });
        return void toast.error(`${EVENT_LABELS[job.event]} · ${job.label} was not sent.`);
      }
      const { data, error } = await supabase.rpc("submit_attendance", {
        _client_ref: job.id,
        _site_id: job.siteId,
        _team_id: job.teamId as string,
        _mode: job.mode,
        _event: job.event,
        _employee_ids: job.employeeIds,
        _lat: job.latitude,
        _lng: job.longitude,
        _accuracy: job.accuracy,
        _photo_paths: job.photos.map(pathOf),
        _gps_age_s: Math.max(0, Math.round((Date.now() - job.gpsTakenAt) / 1000)),
      });
      if (error) {
        patch(job.id, { status: "failed", error: friendlyError(error) });
        if (quiet) return;
        return void toast.error(`${EVENT_LABELS[job.event]} · ${job.label} was not recorded.`, {
          description: friendlyError(error),
        });
      }
      const r = data as unknown as SubmitResult;
      const result: SubmitResult = {
        recorded: r.recorded,
        skipped: Array.isArray(r.skipped) ? r.skipped : [],
        gps_verified: r.gps_verified,
      };
      if (quiet) {
        patch(job.id, { status: "done", error: null, result });
        return refreshSoon();
      }
      await refreshAttendance(queryClient);
      patch(job.id, { status: "done", error: null, result });
      toast.success(
        `${result.recorded} ${result.recorded === 1 ? "worker" : "workers"} recorded · ${job.label}`,
      );
    },
    [patch, queryClient, refreshSoon],
  );

  const enqueue = useCallback(
    (job: SubmitJobInput) => {
      setJobs((cur) => [
        {
          ...job,
          status: "sending",
          createdAt: Date.now(),
          uploaded: 0,
          error: null,
          result: null,
        },
        ...cur,
      ]);
      void run(job);
    },
    [run],
  );
  const retry = useCallback(
    (id: string) => {
      const job = jobs.find((j) => j.id === id);
      if (!job || job.status !== "failed") return;
      patch(id, { status: "sending", error: null });
      void run(job);
    },
    [jobs, patch, run],
  );
  const dismiss = useCallback((id: string) => {
    setJobs((cur) =>
      cur.filter((j) => {
        if (j.id !== id || j.status === "sending") return true;
        j.photos.forEach((p) => URL.revokeObjectURL(p.url));
        sent.current.delete(id);
        return false;
      }),
    );
  }, []);

  const unfinished = jobs.some((j) => j.status !== "done");
  useEffect(() => {
    if (!unfinished) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unfinished]);

  const value = useMemo(() => ({ jobs, enqueue, retry, dismiss }), [jobs, enqueue, retry, dismiss]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSubmitQueue(): QueueValue {
  const value = useContext(Ctx);
  if (!value) throw new Error("useSubmitQueue must be used inside the Site Office");
  return value;
}
