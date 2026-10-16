// The queue as the panel and the badge see it: polled from Homebase every few
// seconds while the Away view is open, every minute otherwise.

import { useSyncExternalStore } from "react";
import { awayState, type AwayState } from "./api";

let current: AwayState | null = null;
let error: string | null = null;
const listeners = new Set<() => void>();
let viewers = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let snapshot: { state: AwayState | null; error: string | null } = { state: current, error };

function emit() {
  snapshot = { state: current, error };
  listeners.forEach((l) => l());
}

export function setAway(s: AwayState) {
  current = s;
  error = null;
  emit();
}

export async function refreshAway() {
  clearTimeout(timer);
  try {
    setAway(await awayState());
  } catch (e) {
    error = String(e instanceof Error ? e.message : e);
    emit();
  }
  timer = setTimeout(refreshAway, viewers > 0 ? 5000 : 60000);
}

export function useAway() {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => snapshot,
  );
}

/** The view is open: poll faster. Returns the "closed" callback. */
export function watchAway(): () => void {
  viewers++;
  void refreshAway();
  return () => {
    viewers--;
  };
}
