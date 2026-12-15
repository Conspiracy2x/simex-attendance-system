import {
  CheckCircle2,
  ChevronLeft,
  Loader2,
  ScanLine,
  TriangleAlert,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  EVENT_LABELS,
  minutesOnDate,
  formatClock,
  ineligibleReason,
  punctuality,
  type DayEvents,
  type EventType,
  type Policy,
} from "@/lib/attendance-rules";
import type { Employee, Site } from "@/lib/site-office";
import { cn } from "@/lib/utils";
import { enableScanSound, playScanSound } from "@/lib/scan-sound";
import { QrScanner } from "./qr-scanner";
import { useSubmitQueue } from "./submit-queue";
import { Pill, type Tone } from "./ui";
import type { LocationGate } from "./use-gps";

/** The same code held in front of the camera is read many times a second; it counts once. */
const REPEAT_MS = 4000;

interface Notice {
  id: string;
  at: number;
  title: string;
  text: string;
  tone: Tone;
}
interface Row extends Notice {
  pending: boolean;
  retryId: string | null;
  discardId: string | null;
}

/**
 * Continuous QR attendance: the camera stays on, each code records one worker for the
 * current session, and the result appears without stopping the next scan.
 */
export function QrAttendance({
  site,
  shiftType,
  event,
  policy,
  policyFor,
  date,
  nowMinutes,
  opening,
  online,
  employees,
  eventsOf,
  inFlight,
  gate,
  onClose,
}: {
  site: Site;
  shiftType: "day" | "night";
  event: EventType;
  policy: Policy;
  policyFor?: (employeeId: string) => Policy;
  date: string;
  nowMinutes: number;
  /** When the current check-in opens, if it has not opened yet. */
  opening: number | null;
  online: boolean;
  employees: readonly Employee[];
  eventsOf: (id: string) => DayEvents;
  /** Workers already on their way to the server for this event. */
  inFlight: ReadonlySet<string>;
  gate: LocationGate;
  onClose: () => void;
}) {
  const queue = useSubmitQueue();
  const [notices, setNotices] = useState<Notice[]>([]);
  const [sound, setSound] = useState(true);
  const [cameraState, setCameraState] = useState<"starting" | "ready" | "error">("starting");
  const last = useRef({ token: "", at: 0 });
  const byToken = useMemo(() => new Map(employees.map((e) => [e.qr_token, e])), [employees]);
  const nameOf = useMemo(() => new Map(employees.map((e) => [e.id, e.full_name])), [employees]);
  const blocked = !queue.ready
    ? "Loading pending captures. Please wait."
    : !gate.ok
      ? gate.message
      : opening !== null
        ? `${EVENT_LABELS[event]} opens at ${formatClock(opening)}.`
        : null;

  // The scanner calls this many times a second, so it always reads the newest values.
  const pendingIds = new Set(
    queue.jobs
      .filter(
        (j) =>
          j.siteId === site.id &&
          j.date === date &&
          j.event === event &&
          (j.status === "waiting" || j.status === "sending"),
      )
      .flatMap((j) => j.employeeIds),
  );
  const latest = {
    blocked,
    byToken,
    event,
    eventsOf,
    inFlight,
    gate,
    sound,
    site,
    shiftType,
    date,
    pendingIds,
  };
  const live = useRef(latest);
  live.current = latest;
  const handleScan = useCallback(
    async (raw: string) => {
      const c = live.current;
      const token = raw.trim();
      const at = Date.now();
      const repeat = token === last.current.token && at - last.current.at < REPEAT_MS;
      last.current = { token, at };
      if (repeat) return;
      const reject = (title: string, text: string, tone: Tone = "bad") => {
        setNotices((cur) =>
          [{ id: crypto.randomUUID(), at, title, text, tone }, ...cur].slice(0, 30),
        );
        if (c.sound) playScanSound(false);
        navigator.vibrate?.([60, 60, 60]);
      };
      const worker = c.byToken.get(token);
      if (!worker) return reject("Code not recognised", "This is not a worker code for this site.");
      if (c.blocked || !c.gate.reading)
        return reject(worker.full_name, `Not recorded. ${c.blocked ?? ""}`);
      if (worker.status !== "active")
        return reject(worker.full_name, "Not recorded. This worker is not active.");
      if (c.pendingIds.has(worker.id))
        return reject(worker.full_name, "Attendance pending, not recorded yet", "warn");
      if (c.inFlight.has(worker.id))
        return reject(worker.full_name, "Attendance already recorded", "warn");
      const reason = ineligibleReason(c.event, c.eventsOf(worker.id));
      if (reason)
        return reject(
          worker.full_name,
          reason === "Attendance already recorded" ? reason : `Not recorded. ${reason}.`,
          "warn",
        );
      const saved = await queue.enqueue({
        id: crypto.randomUUID(),
        siteId: c.site.id,
        ...(c.shiftType === "night" ? { shiftType: c.shiftType } : {}),
        date: c.date,
        teamId: null,
        mode: "qr",
        event: c.event,
        label: "QR scan",
        employeeIds: [worker.id],
        latitude: c.gate.reading.latitude,
        longitude: c.gate.reading.longitude,
        accuracy: c.gate.reading.accuracy,
        gpsTakenAt: c.gate.reading.takenAt,
        photoWindowMin: policy.photoWindowMin,
        photos: [],
      });
      if (!saved) return;
      if (c.sound) playScanSound(true);
      navigator.vibrate?.(80);
    },
    [queue, policy.photoWindowMin],
  );

  const scans = queue.jobs.filter(
    (j) => j.mode === "qr" && j.siteId === site.id && j.date === date,
  );
  const recorded = scans.filter((j) => j.status === "done").length;
  const sending = scans.filter((j) => j.status === "sending").length;
  const waiting = scans.filter((j) => j.status === "waiting").length;
  const rows: Row[] = [
    ...scans.map((j): Row => {
      const title = nameOf.get(j.employeeIds[0] ?? "") ?? "Worker";
      const when = j.result?.recordedAt ? minutesOnDate(j.result.recordedAt / 1000, j.date) : null;
      const base = { id: j.id, at: j.createdAt, title, retryId: null, discardId: null };
      if (j.status === "waiting" || j.status === "sending")
        return {
          ...base,
          pending: true,
          tone: "neutral",
          discardId: j.status === "waiting" ? j.id : null,
          text: `${EVENT_LABELS[j.event]} · ${j.status === "waiting" ? "saved on this device · pending, not recorded" : "sending…"}`,
        };
      if (j.status === "done") {
        const note =
          when === null
            ? { tone: "good" as const, text: "Recorded" }
            : punctuality(j.event, when, policyFor?.(j.employeeIds[0] ?? "") ?? policy);
        return {
          ...base,
          pending: false,
          tone: note.tone,
          text: `${EVENT_LABELS[j.event]} · ${when === null ? "recorded" : formatClock(when)} · ${note.text}`,
        };
      }
      const duplicate = /already/i.test(j.error ?? "");
      return {
        ...base,
        pending: false,
        tone: duplicate ? "warn" : "bad",
        text: duplicate ? "Attendance already recorded" : `Not recorded. ${j.error ?? ""}`,
        retryId: duplicate ? null : j.id,
        discardId: j.id,
      };
    }),
    ...notices.map((n): Row => ({ ...n, pending: false, retryId: null, discardId: null })),
  ].sort((a, b) => b.at - a.at);
  const newest = rows[0];

  return (
    <section aria-label="QR attendance" className="grid min-w-0 grid-cols-1 gap-3">
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2">
        <Button type="button" variant="ghost" className="h-11 px-2" onClick={onClose}>
          <ChevronLeft aria-hidden="true" /> Back
        </Button>
        <p className="min-w-0 truncate text-right text-sm font-medium text-foreground">
          {EVENT_LABELS[event]} · {formatClock(nowMinutes)}
        </p>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="size-11"
          aria-pressed={sound}
          aria-label={sound ? "Turn scan sound off" : "Turn scan sound on"}
          title={sound ? "Turn scan sound off" : "Turn scan sound on"}
          onClick={() => {
            if (!sound) enableScanSound();
            setSound((s) => !s);
          }}
        >
          {sound ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Pill tone={gate.ok ? "good" : gate.state.status === "locating" ? "neutral" : "bad"}>
          {gate.ok
            ? "Inside site"
            : gate.state.status === "locating"
              ? "Checking location…"
              : "Location not verified"}
        </Pill>
        <Pill tone="brand">{recorded} recorded</Pill>
        {sending > 0 ? <Pill>{sending} sending</Pill> : null}
        {waiting > 0 ? <Pill tone="warn">{waiting} pending</Pill> : null}
        <span className="w-full min-w-0 truncate text-xs text-muted-foreground sm:w-auto sm:flex-1">
          {site.name}
        </span>
      </div>
      {!online ? (
        <p
          role="status"
          className="border-l-4 border-warning bg-warning/10 px-3 py-2 text-sm text-warning"
        >
          Offline · scans are saved as pending on this device. Reconnect soon; expired captures must
          be recorded again.
        </p>
      ) : null}
      <QrScanner active={blocked === null} onScan={handleScan} onStateChange={setCameraState}>
        {blocked ? (
          <div
            role="alert"
            className="relative grid gap-3 bg-navy/85 p-4 text-center text-sm text-navy-foreground"
          >
            <TriangleAlert className="mx-auto size-7" aria-hidden="true" />
            <p className="font-medium">Scanning is paused</p>
            <p>{blocked}</p>
            {!gate.ok ? (
              <Button
                type="button"
                variant="secondary"
                className="mx-auto h-11"
                disabled={gate.state.status === "locating"}
                onClick={gate.locate}
              >
                Check location again
              </Button>
            ) : null}
          </div>
        ) : null}
      </QrScanner>
      <div
        aria-live="polite"
        className={cn(
          "grid min-h-16 grid-cols-[auto_minmax(0,1fr)] items-center gap-3 rounded-lg border px-4 py-3",
          !newest
            ? "bg-card"
            : newest.tone === "good"
              ? "border-success/40 bg-success/10"
              : newest.tone === "bad"
                ? "border-destructive/40 bg-destructive/10"
                : newest.tone === "warn"
                  ? "border-warning/40 bg-warning/10"
                  : "bg-card",
        )}
      >
        {!newest ? (
          <ScanLine className="size-6 text-primary" aria-hidden="true" />
        ) : newest.pending ? (
          <Loader2 className="size-6 animate-spin text-primary" aria-hidden="true" />
        ) : newest.tone === "good" ? (
          <CheckCircle2 className="size-6 text-success" aria-hidden="true" />
        ) : (
          <TriangleAlert
            className={cn("size-6", newest.tone === "bad" ? "text-destructive" : "text-warning")}
            aria-hidden="true"
          />
        )}
        <div className="min-w-0">
          <p className="truncate font-semibold text-foreground">
            {newest
              ? newest.title
              : cameraState === "error"
                ? "Camera unavailable"
                : cameraState !== "ready"
                  ? "Starting camera…"
                  : blocked
                    ? "Scanning paused"
                    : "Ready to scan"}
          </p>
          <p className="text-sm leading-5 text-muted-foreground">
            {newest
              ? newest.text
              : cameraState === "error"
                ? "Allow camera access, then try the camera again. No scan has been recorded."
                : cameraState !== "ready"
                  ? "Waiting for camera access. No scan has been recorded."
                  : (blocked ??
                    "Hold a worker's QR code in front of the camera. The camera stays on for the next worker.")}
          </p>
          {newest?.retryId || newest?.discardId ? (
            <div className="mt-2 flex flex-wrap gap-2">
              {newest.retryId && online ? (
                <Button
                  variant="outline"
                  className="h-11"
                  onClick={() => queue.retry(newest.retryId ?? "")}
                >
                  Retry
                </Button>
              ) : null}
              {newest.discardId ? (
                <Button
                  variant="outline"
                  className="h-11"
                  onClick={() => queue.dismiss(newest.discardId ?? "")}
                >
                  Discard
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
      {rows.length > 1 ? (
        <div>
          <h2 className="mb-2 text-sm font-semibold">Recent scans</h2>
          <ul className="grid max-h-72 gap-1 overflow-y-auto">
            {rows.slice(1, 31).map((r) => (
              <li
                key={r.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-md border bg-card px-3 py-2 text-sm"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">{r.title}</p>
                  <p
                    className={cn(
                      "break-words text-xs leading-5",
                      r.tone === "bad"
                        ? "text-destructive"
                        : r.tone === "warn"
                          ? "text-warning"
                          : "text-muted-foreground",
                    )}
                  >
                    {r.text}
                  </p>
                </div>
                <div className="grid gap-1">
                  {r.retryId && online ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11"
                      onClick={() => queue.retry(r.retryId ?? "")}
                    >
                      Retry
                    </Button>
                  ) : null}
                  {r.discardId ? (
                    <Button
                      variant="outline"
                      className="h-11"
                      onClick={() => queue.dismiss(r.discardId ?? "")}
                    >
                      Discard
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
