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
  dhakaNow,
  formatClock,
  ineligibleReason,
  punctuality,
  type DayEvents,
  type EventType,
  type Policy,
} from "@/lib/attendance-rules";
import type { Employee, Site } from "@/lib/site-office";
import { cn } from "@/lib/utils";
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
}

let audio: AudioContext | null = null;
function beep(ok: boolean) {
  try {
    audio ??= new AudioContext();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = ok ? 880 : 220;
    gain.gain.value = 0.15;
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + (ok ? 0.09 : 0.22));
  } catch {
    /* sound is optional */
  }
}

/**
 * Continuous QR attendance: the camera stays on, each code records one worker for the
 * current session, and the result appears without stopping the next scan.
 */
export function QrAttendance({
  site,
  event,
  policy,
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
  event: EventType;
  policy: Policy;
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
  const last = useRef({ token: "", at: 0 });
  const byToken = useMemo(() => new Map(employees.map((e) => [e.qr_token, e])), [employees]);
  const nameOf = useMemo(() => new Map(employees.map((e) => [e.id, e.full_name])), [employees]);
  const blocked = !online
    ? "No internet connection. Scans cannot be recorded until you are back online."
    : !gate.ok
      ? gate.message
      : opening !== null
        ? `${EVENT_LABELS[event]} opens at ${formatClock(opening)}.`
        : null;

  // The scanner calls this many times a second, so it always reads the newest values.
  const latest = { blocked, byToken, event, eventsOf, inFlight, gate, sound, site, date };
  const live = useRef(latest);
  live.current = latest;
  const handleScan = useCallback(
    (raw: string) => {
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
        if (c.sound) beep(false);
        navigator.vibrate?.([60, 60, 60]);
      };
      const worker = c.byToken.get(token);
      if (!worker) return reject("Code not recognised", "This is not a worker code for this site.");
      if (c.blocked || !c.gate.reading)
        return reject(worker.full_name, `Not recorded. ${c.blocked ?? ""}`);
      if (worker.status !== "active")
        return reject(worker.full_name, "Not recorded. This worker is not active.");
      if (c.inFlight.has(worker.id))
        return reject(worker.full_name, "Attendance already recorded", "warn");
      const reason = ineligibleReason(c.event, c.eventsOf(worker.id));
      if (reason)
        return reject(
          worker.full_name,
          reason === "Attendance already recorded" ? reason : `Not recorded. ${reason}.`,
          "warn",
        );
      queue.enqueue({
        id: crypto.randomUUID(),
        siteId: c.site.id,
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
        photos: [],
      });
      if (c.sound) beep(true);
      navigator.vibrate?.(80);
    },
    [queue],
  );

  const scans = queue.jobs.filter(
    (j) => j.mode === "qr" && j.siteId === site.id && j.date === date,
  );
  const recorded = scans.filter((j) => j.status === "done").length;
  const sending = scans.filter((j) => j.status === "sending").length;
  const rows: Row[] = [
    ...scans.map((j): Row => {
      const title = nameOf.get(j.employeeIds[0] ?? "") ?? "Worker";
      const when = dhakaNow(new Date(j.createdAt)).minutes;
      const base = { id: j.id, at: j.createdAt, title, retryId: null };
      if (j.status === "sending")
        return {
          ...base,
          pending: true,
          tone: "neutral",
          text: `${EVENT_LABELS[j.event]} · sending…`,
        };
      if (j.status === "done") {
        const note = punctuality(j.event, when, policy);
        return {
          ...base,
          pending: false,
          tone: note.tone,
          text: `${EVENT_LABELS[j.event]} · ${formatClock(when)} · ${note.text}`,
        };
      }
      const duplicate = /already/i.test(j.error ?? "");
      return {
        ...base,
        pending: false,
        tone: duplicate ? "warn" : "bad",
        text: duplicate ? "Attendance already recorded" : `Not recorded. ${j.error ?? ""}`,
        retryId: duplicate ? null : j.id,
      };
    }),
    ...notices.map((n): Row => ({ ...n, pending: false, retryId: null })),
  ].sort((a, b) => b.at - a.at);
  const newest = rows[0];

  return (
    <section aria-label="QR attendance" className="grid gap-3">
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
          onClick={() => setSound((s) => !s)}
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
        <span className="min-w-0 truncate text-xs text-muted-foreground">{site.name}</span>
      </div>
      <QrScanner active={blocked === null} onScan={handleScan}>
        {blocked ? (
          <div
            role="alert"
            className="absolute inset-0 grid place-content-center gap-3 bg-navy/85 p-5 text-center text-sm text-navy-foreground"
          >
            <TriangleAlert className="mx-auto size-7" aria-hidden="true" />
            <p className="font-medium">Scanning is paused</p>
            <p>{blocked}</p>
            {online && !gate.ok ? (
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
            {newest ? newest.title : "Ready to scan"}
          </p>
          <p className="text-sm leading-5 text-muted-foreground">
            {newest
              ? newest.text
              : "Hold a worker's QR code in front of the camera. The camera stays on for the next worker."}
          </p>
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
                      "truncate text-xs",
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
                {r.retryId ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-9"
                    onClick={() => queue.retry(r.retryId ?? "")}
                  >
                    Retry
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
