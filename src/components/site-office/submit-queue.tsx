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

import { withPayroll } from "@/integrations/supabase/payroll-database";
import { supabase } from "@/integrations/supabase/client";
import { EVENT_LABELS } from "@/lib/attendance-rules";
import {
  deletePendingJob,
  gpsAgeSeconds,
  loadPendingJobs,
  queueEvidenceError,
  savePendingJob,
  type SubmitJob,
  type SubmitJobInput,
  type SubmitResult,
} from "@/lib/attendance-queue";
import { friendlyError, refreshAttendance } from "@/lib/site-office";

export type { SubmitJob, SubmitJobInput, SubmitResult } from "@/lib/attendance-queue";
interface QueueValue {
  jobs: SubmitJob[];
  ready: boolean;
  enqueue: (job: SubmitJobInput) => Promise<boolean>;
  retry: (id: string) => void;
  dismiss: (id: string) => void;
}
const Ctx = createContext<QueueValue | null>(null);

/** Device-local provisional captures; only the original server RPC can confirm attendance. */
export function SubmitQueueProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const queryClient = useQueryClient();
  const [jobs, setJobs] = useState<SubmitJob[]>([]);
  const [ready, setReady] = useState(false);
  const records = useRef(new Map<string, SubmitJob>());
  const active = useRef(new Set<string>());
  const discarded = useRef(new Set<string>());
  const alive = useRef(true);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writes = useRef(new Map<string, Promise<void>>());
  const publish = useCallback(() => {
    if (alive.current)
      setJobs([...records.current.values()].sort((a, b) => b.createdAt - a.createdAt));
  }, []);
  // Serialise updates per capture so a slower "waiting" write cannot overwrite "done".
  const persist = useCallback(
    (job: SubmitJob) => {
      const next = (writes.current.get(job.id) ?? Promise.resolve())
        .catch(() => undefined)
        .then(() =>
          job.status === "done" ? deletePendingJob(userId, job.id) : savePendingJob(userId, job),
        );
      writes.current.set(job.id, next);
      return next;
    },
    [userId],
  );
  const patch = useCallback(
    async (id: string, change: Partial<SubmitJob>) => {
      const previous = records.current.get(id);
      if (!previous) return;
      const updated = { ...previous, ...change };
      records.current.set(id, updated);
      publish();
      await persist(updated);
    },
    [persist, publish],
  );
  const refreshSoon = useCallback(() => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => void refreshAttendance(queryClient), 1500);
  }, [queryClient]);

  const run = useCallback(
    async (job: SubmitJob) => {
      if (
        !alive.current ||
        discarded.current.has(job.id) ||
        active.current.has(job.id) ||
        !navigator.onLine
      )
        return;
      active.current.add(job.id);
      try {
        const { data: auth } = await supabase.auth.getSession();
        if (!alive.current || discarded.current.has(job.id) || auth.session?.user.id !== userId)
          return;
        await patch(job.id, { status: "sending", error: null });
        const evidenceError = queueEvidenceError(job, Date.now());
        if (evidenceError) {
          // An interrupted response may already have committed. Read it back, never re-record it.
          const { data: batch, error: lookupError } = await supabase
            .from("attendance_batches")
            .select("id,submitted_at,gps_verified")
            .eq("client_ref", job.id)
            .eq("submitted_by", userId)
            .maybeSingle();
          if (lookupError) throw lookupError;
          if (batch) {
            const { count, error } = await supabase
              .from("attendance_records")
              .select("id", { count: "exact", head: true })
              .eq("batch_id", batch.id)
              .eq("status", "confirmed");
            if (error) throw error;
            await patch(job.id, {
              status: "done",
              error: null,
              result: {
                recorded: count ?? 0,
                skipped: [],
                gps_verified: batch.gps_verified,
                recordedAt: new Date(batch.submitted_at).getTime(),
              },
            });
            refreshSoon();
            return;
          }
          await patch(job.id, { status: "failed", error: evidenceError });
          return;
        }
        const pathOf = (p: SubmitJob["photos"][number], i: number) =>
          `${job.siteId}/${job.date}/${job.id}/${i + 1}-${p.id.slice(0, 8)}.${p.extension}`;
        let uploaded = 0;
        for (const [i, photo] of job.photos.entries()) {
          if (!alive.current) return;
          if (!navigator.onLine) {
            await patch(job.id, { status: "waiting" });
            return;
          }
          const { error } = await supabase.storage
            .from("attendance-photos")
            .upload(pathOf(photo, i), photo.blob, { contentType: photo.blob.type, upsert: false });
          if (error && !/exists|duplicate/i.test(error.message)) throw error;
          uploaded++;
          await patch(job.id, { uploaded });
        }
        if (!alive.current) return;
        if (!navigator.onLine) {
          await patch(job.id, { status: "waiting" });
          return;
        }
        const expiredAfterUpload = queueEvidenceError(job, Date.now());
        if (expiredAfterUpload) {
          await patch(job.id, { status: "failed", error: expiredAfterUpload });
          return;
        }
        const attendanceArgs = {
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
          _gps_age_s: gpsAgeSeconds(job, Date.now()),
        };
        const { data, error } = job.shiftType
          ? await withPayroll(supabase).rpc("submit_site_shift_attendance", {
              ...attendanceArgs,
              _shift_type: job.shiftType,
              _work_date: job.date,
            })
          : await supabase.rpc("submit_attendance", attendanceArgs);
        if (error) throw error;
        const raw = data as unknown as SubmitResult & { recorded_at?: number };
        const result: SubmitResult = {
          recorded: raw.recorded,
          skipped: Array.isArray(raw.skipped) ? raw.skipped : [],
          gps_verified: raw.gps_verified,
          ...(raw.recorded_at ? { recordedAt: raw.recorded_at * 1000 } : {}),
        };
        await patch(job.id, { status: "done", error: null, result });
        refreshSoon();
        if (job.mode !== "qr") toast.success(`${result.recorded} workers recorded · ${job.label}`);
      } catch (error) {
        if (!alive.current) return;
        try {
          await patch(job.id, {
            status: navigator.onLine ? "failed" : "waiting",
            error: friendlyError(error),
          });
        } catch {
          toast.error(
            "Device storage is unavailable. Keep this page open until pending attendance is sent.",
          );
        }
      } finally {
        active.current.delete(job.id);
      }
    },
    [patch, refreshSoon, userId],
  );

  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    void loadPendingJobs(userId)
      .then((saved) => {
        if (cancelled) {
          saved.forEach((j) => j.photos.forEach((p) => URL.revokeObjectURL(p.url)));
          return;
        }
        saved.forEach((j) => records.current.set(j.id, j));
        publish();
        setReady(true);
        saved.filter((j) => j.status === "waiting").forEach((j) => void run(j));
      })
      .catch(() => {
        if (!cancelled)
          toast.error(
            "Device storage is unavailable. Attendance cannot be saved safely on this browser.",
          );
      });
    const resume = () =>
      records.current.forEach((job) => {
        if (job.status === "waiting") void run(job);
      });
    window.addEventListener("online", resume);
    return () => {
      cancelled = true;
      alive.current = false;
      window.removeEventListener("online", resume);
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, [publish, run, userId]);

  const enqueue = useCallback(
    async (input: SubmitJobInput) => {
      if (!ready || !alive.current) {
        toast.error("Pending attendance is still loading. Please wait before recording.");
        return false;
      }
      if (records.current.has(input.id)) return false;
      const job: SubmitJob = {
        ...input,
        status: "waiting",
        createdAt: Date.now(),
        uploaded: 0,
        error: null,
        result: null,
      };
      records.current.set(job.id, job);
      publish();
      try {
        await persist(job);
        void run(job);
        return true;
      } catch {
        records.current.delete(job.id);
        publish();
        toast.error(
          "Not saved. Device storage is full or unavailable. Keep this capture open and try again.",
        );
        return false;
      }
    },
    [persist, publish, ready, run],
  );
  const retry = useCallback(
    (id: string) => {
      const job = records.current.get(id);
      if (job && (job.status === "failed" || job.status === "waiting")) void run(job);
    },
    [run],
  );
  const dismiss = useCallback(
    (id: string) => {
      const job = records.current.get(id);
      if (!job || job.status === "sending" || active.current.has(id)) return;
      if (
        job.status !== "done" &&
        !window.confirm("Discard this pending capture? It has not been recorded.")
      )
        return;
      discarded.current.add(id);
      void (writes.current.get(id) ?? Promise.resolve())
        .catch(() => undefined)
        .then(() => deletePendingJob(userId, id))
        .then(() => {
          records.current.delete(id);
          job.photos.forEach((p) => URL.revokeObjectURL(p.url));
          writes.current.delete(id);
          publish();
        })
        .catch(() => {
          discarded.current.delete(id);
          toast.error("This capture could not be removed from device storage. Try again.");
        });
    },
    [publish, userId],
  );

  const unfinished = jobs.some((j) => j.status !== "done");
  useEffect(() => {
    if (!unfinished) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unfinished]);
  const value = useMemo(
    () => ({ jobs, ready, enqueue, retry, dismiss }),
    [jobs, ready, enqueue, retry, dismiss],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSubmitQueue(): QueueValue {
  const value = useContext(Ctx);
  if (!value) throw new Error("useSubmitQueue must be used inside the signed-in app");
  return value;
}
