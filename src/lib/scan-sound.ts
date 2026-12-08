let audio: AudioContext | null = null;

/** Mobile browsers need sound unlocked by a tap, before the first camera scan. */
export function enableScanSound(): void {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume().catch(() => undefined);
  } catch {
    /* A phone without audio still records normally. */
  }
}

export function playScanSound(ok: boolean): void {
  if (!audio || audio.state !== "running") return;
  try {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = ok ? 880 : 220;
    gain.gain.value = 0.15;
    osc.connect(gain).connect(audio.destination);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start();
    osc.stop(audio.currentTime + (ok ? 0.09 : 0.22));
  } catch {
    /* Sound is optional. */
  }
}
