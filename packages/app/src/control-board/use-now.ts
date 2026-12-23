import { useCallback, useEffect, useSyncExternalStore, type RefObject } from "react";
import { Dimensions } from "react-native";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { isNative } from "@/constants/platform";
import { getIsAppVisible } from "@/utils/app-visibility";

// One shared 1 s clock for every timer on the board. The board stays open for hours, and on a phone
// or tablet every render copies the tree above what changed (docs/control-board.md, "Left open for
// hours"). So a readout renders only when what it shows changes, and a tick nobody can see renders
// nothing.

export const MINUTE_MS = 60_000;

// Each copied tree sits in native memory, and Hermes counts only its small handle: with no reason to
// collect, the timers alone piled up 43 MB a minute. This much counted garbage per tick makes it
// collect every minute or so.
const TICK_WEIGHT_BYTES = 2 * 1024 * 1024;

const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;

function tick(): void {
  if (!getIsAppVisible()) return;
  now = Date.now();
  for (const notify of listeners) notify();
  if (isNative) void new ArrayBuffer(TICK_WEIGHT_BYTES);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === null) {
    now = Date.now();
    timer = setInterval(tick, 1000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** The time now in ms, held until the next whole `stepMs`. It renders the caller on each step. */
export function useNow(stepMs: number): number {
  const read = () => Math.floor(now / stepMs) * stepMs;
  return useSyncExternalStore(subscribe, read, read);
}

interface Measurable {
  getBoundingClientRect(): { top: number; bottom: number };
}

function isOffScreen(target: Measurable | null): boolean {
  if (!target) return false;
  const { top, bottom } = target.getBoundingClientRect();
  // Nothing has a height before its first layout.
  return bottom > top && (bottom <= 0 || top >= Dimensions.get("window").height);
}

/**
 * What `format` makes of the time now. It renders the caller only when that text changes, and not
 * while `target` is scrolled off the screen; the text is right again within a second of its return.
 */
export function useNowText(
  format: (now: number) => string,
  target: RefObject<Measurable | null>,
): string {
  const subscribeInView = useCallback(
    (notify: () => void) =>
      subscribe(() => {
        if (!isOffScreen(target.current)) notify();
      }),
    [target],
  );
  const read = () => format(now);
  return useSyncExternalStore(subscribeInView, read, read);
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
