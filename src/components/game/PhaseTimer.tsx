"use client";

import { phaseCountdown } from "@/lib/game/phase-clock";
import { useSecondClock } from "@/lib/second-clock";

/**
 * 페이즈 잔여 시간 카운트다운.
 *
 * 권위는 서버다. 서버 `mafia.match_phases.expected_ended_at` (pg_cron +
 * phase-advance 가 만료를 감지하는 바로 그 값) 까지 남은 초를 *표시만* 한다.
 * 종료/전환은 서버가 수행하므로 여기서 페이즈를 넘기지 않는다.
 */
export function PhaseTimer({
  expectedEndedAt,
  label,
}: {
  expectedEndedAt: string | null;
  label?: string;
}) {
  const target = expectedEndedAt ? Date.parse(expectedEndedAt) : NaN;
  const now = useSecondClock(Number.isFinite(target));
  if (Number.isNaN(target) || now === null) return null;

  const { stage, leftSec: left } = phaseCountdown(target, now);
  const mm = Math.floor(left / 60);
  const ss = left % 60;
  const transitioning = stage !== "running";
  const closing = stage === "waiting" ? "다음 단계 기다리는 중" : "결과 집계 중";
  const display = transitioning ? `${closing}…` : mm > 0 ? `${mm}:${String(ss).padStart(2, "0")}` : `${ss}초`;
  const urgent = left > 0 && left <= 10;

  return (
    <div
      role="timer"
      aria-label={transitioning ? `${label ? label + " " : ""}${closing}` : `${label ? label + " " : ""}남은 시간 ${left}초`}
      className={`pointer-events-none inline-flex select-none items-center gap-2 rounded-full border px-3 py-1 font-mono text-sm tabular-nums shadow-lg backdrop-blur-sm ${
        urgent
          ? "border-red-500/40 bg-red-950/50 text-red-200"
          : transitioning
            ? "border-white/15 bg-black/40 text-white/60"
            : "border-white/15 bg-black/40 text-white/75"
      }`}
    >
      {label ? (
        <span className="text-[0.625rem] uppercase tracking-widest opacity-60">{label}</span>
      ) : null}
      {transitioning ? (
        <span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-white/70" />
      ) : null}
      <span aria-hidden="true">{display}</span>
    </div>
  );
}
