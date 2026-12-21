import { useEffect, useSyncExternalStore } from "react";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";

// One shared 1 s clock for every timer on the board, so twenty live timers cost one interval
// and only the readouts re-render, never the whole board.

const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === null) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const notify of listeners) notify();
    }, 1000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** The time now in ms, updated once a second while any readout shows it. */
export function useNow(): number {
  return useSyncExternalStore(
    subscribe,
    () => now,
    () => now,
  );
}

const KEEP_AWAKE_TAG = "paseo-control-board";

/** Keeps the screen on while `enabled` and the caller is mounted. */
export function useBoardKeepAwake(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    // Web needs the Screen Wake Lock API, which some browsers refuse; the board works anyway.
    void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    return () => {
      void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
    };
  }, [enabled]);
}
