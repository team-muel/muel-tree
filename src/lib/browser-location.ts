"use client";
import { activitySearch } from "./react19-lifecycle";
export function serverEmptyLocation() { return ""; }
export function getActivitySearch() {
  return typeof window === "undefined" ? "" : activitySearch(window.location.search);
}
export function subscribeBrowserLocation(callback: () => void) {
  window.addEventListener("popstate", callback);
  window.addEventListener("hashchange", callback);
  return () => {
    window.removeEventListener("popstate", callback);
    window.removeEventListener("hashchange", callback);
  };
}
