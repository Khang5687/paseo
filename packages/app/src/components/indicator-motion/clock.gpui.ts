// The GPUI engine draws the whole window again on every frame the native animation driver runs, also
// when no view changed. A timer that sets the clock's value draws only when it fires.
import type { Animated } from "react-native";
// @ts-expect-error The extension names the shared file; without it Metro picks this one.
import { type ClockDriver, createIndicatorClock } from "./clock.ts";

// @ts-expect-error As above.
export * from "./clock.ts";

const TICK_MS = 1000 / 15;

function countByTimer(elapsedMs: Animated.Value, fromMs: number): ClockDriver {
  let timer: ReturnType<typeof setInterval> | undefined;
  let startedAt = 0;
  const elapsed = () => fromMs + performance.now() - startedAt;
  return {
    start() {
      startedAt = performance.now();
      timer = setInterval(() => elapsedMs.setValue(elapsed()), TICK_MS);
    },
    stop(onHeld) {
      clearInterval(timer);
      onHeld(elapsed());
    },
  };
}

export const sharedIndicatorClock = createIndicatorClock(undefined, undefined, countByTimer);
