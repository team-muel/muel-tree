"use client";
const LOCAL_EVENT = "gomdori:storage-change";
export function serverEmptyStorage(): string | null { return null; }
export function readStorage(key: string): string | null {
  try { return typeof window === "undefined" ? null : window.localStorage.getItem(key); }
  catch { return null; }
}
export function subscribeStorage(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(LOCAL_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(LOCAL_EVENT, callback);
  };
}
export function writeStorage(key: string, data: string): boolean {
  try {
    window.localStorage.setItem(key, data);
    window.dispatchEvent(new Event(LOCAL_EVENT));
    return true;
  } catch { return false; }
}
