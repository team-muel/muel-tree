"use client";

/**
 * 직업 추측 로컬 저장소 (R3 1단계 — 백엔드 0).
 *
 * 사용자 의도 (2026-06-12): 타인의 프로필을 눌러 진영·직업을 추측하고 메모로
 * "저장해놓는" 흐름. 1단계는 내 화면 한정 — matchId 별로 localStorage 에 보관해
 * 새로고침에도 살아남는다. 서버 집계(추리 정확도)는 후속 트랜치.
 */

import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { readStorage, subscribeStorage, serverEmptyStorage, writeStorage } from "@/lib/browser-storage";
import { parseStoredMap } from "@/lib/react19-lifecycle";

export type InspectGuess = {
  /** 추측 진영: "angel" | "demon" | "neutral" | "" (미정). */
  faction?: string;
  /** 추측 직업 id (gomdori-roles). */
  role?: string;
  memo?: string;
};

export type InspectGuessMap = Record<string, InspectGuess>;

function keyFor(matchId?: string | null): string {
  return `gomdori:inspect:${matchId ?? "preview"}`;
}



/** matchId 범위의 추측 맵 + 저장기. localStorage 백엔드(없으면 메모리). */
export function useInspectGuesses(matchId?: string | null, enabled = true) {
  const key = keyFor(matchId);
  const getSnapshot = useCallback(() => enabled ? readStorage(key) : null, [enabled, key]);
  const raw = useSyncExternalStore(subscribeStorage, getSnapshot, serverEmptyStorage);
  const persisted = useMemo(() => parseStoredMap<InspectGuess>(raw), [raw]);
  const [scope, setScope] = useState({ key, enabled, revision: 0 });
  const fallbackRef = useRef<{ revision: number; data: InspectGuessMap } | null>(null);
  const [fallback, setFallback] = useState<{ revision: number; data: InspectGuessMap } | null>(null);
  if (scope.key !== key || scope.enabled !== enabled) {
    setScope({ key, enabled, revision: scope.revision + 1 });
    setFallback(null);
  }
  const guesses = enabled ? (fallback?.revision === scope.revision ? fallback.data : persisted) : {};

  const save = useCallback((userId: string, guess: InspectGuess) => {
    if (!enabled) return;
    const current = fallbackRef.current?.revision === scope.revision
      ? fallbackRef.current.data : parseStoredMap<InspectGuess>(readStorage(key));
    const next = { ...current, [userId]: guess };
    // Storage writes are event effects, never an impure state updater.
    if (writeStorage(key, JSON.stringify(next))) {
      fallbackRef.current = null;
      setFallback(null);
    } else {
      const scoped = { revision: scope.revision, data: next };
      fallbackRef.current = scoped;
      setFallback(scoped);
    }
  }, [enabled, key, scope.revision]);

  return { guesses, save };
}
