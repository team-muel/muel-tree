// Server-authoritative deadline: display and read-only catch-up, never advance.
export const CLOSING_MS = 5_000;
const MIN_OFFSET_MS = 750;
let samples: number[] = [];
export function noteServerTime(iso: unknown, receivedAtMs = Date.now()): void {
  const server = typeof iso === "string" ? Date.parse(iso) : NaN;
  if (Number.isFinite(server)) samples = [...samples, server - receivedAtMs].slice(-10);
}
export function serverOffsetMs(): number {
  if (!samples.length) return 0;
  const best = Math.max(...samples);
  return Math.abs(best) < MIN_OFFSET_MS ? 0 : best;
}
export function resetServerTime(): void { samples = []; }
export type PhaseCountdown = { stage: "running" | "closing" | "waiting"; leftSec: number };
export function phaseCountdown(targetMs: number, deviceNowMs: number, offsetMs = serverOffsetMs()): PhaseCountdown {
  const left = targetMs - (deviceNowMs + offsetMs);
  if (left > 0) return { stage: "running", leftSec: Math.ceil(left / 1000) };
  return { stage: -left < CLOSING_MS ? "closing" : "waiting", leftSec: 0 };
}
export function overdueRefetchDelayMs(attempt: number): number { return attempt < 5 ? 3_000 : 15_000; }
