"use client";
import { useSyncExternalStore } from "react";

function readClock() { return Math.floor(Date.now() / 1000) * 1000; }
function serverClock(): number | null { return null; }
function subscribeClock(onChange: () => void) {
  const id = setInterval(onChange, 1000);
  return () => clearInterval(id);
}
function subscribeIdle() { return () => {}; }
/** A one-second client clock with a stable SSR snapshot and explicit cleanup. */
export function useSecondClock(enabled: boolean): number | null {
  return useSyncExternalStore(enabled ? subscribeClock : subscribeIdle, enabled ? readClock : serverClock, serverClock);
}
