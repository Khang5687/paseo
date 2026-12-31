/**
 * How long a stepped indicator holds each position: thirty positions a second.
 *
 * A window is drawn again every time something in it moves, and two indicators only share a frame
 * when their steps turn over at the same instant. Every stepped indicator moves on this one grid,
 * counted from the same origin, so a ring and a shimmer on screen together still cost thirty frames
 * a second.
 */
export const INDICATOR_STEP_MS = 1000 / 30;

// Where the step grid starts on the document timeline. Browsers stamp a frame at a whole number of
// microseconds, often coarsened to 5 or 100. Each loop works out a step boundary from its own
// duration, so floating-point rounding can put a boundary that falls exactly on a frame's stamp
// before that frame for one loop and after it for another: the two then turn over on consecutive
// frames, and the window draws one more. Every third boundary of a grid from 0 is a whole number of
// milliseconds and so falls on a stamp. Starting the grid 2.5 µs in keeps every boundary at least
// a sixth of a microsecond from any stamp, far beyond the rounding.
export const STEP_GRID_ORIGIN_MS = 0.0025;

/** The whole number of indicator steps closest to `periodMs`, and never fewer than one. */
export function getIndicatorSteps(periodMs: number, stepMs = INDICATOR_STEP_MS): number {
  return Math.max(1, Math.round(periodMs / stepMs));
}

/**
 * Every second step of the grid, for an indicator that reads the same at fifteen positions a
 * second. It turns over only where the others do, so beside a ring it costs no frames of its own.
 */
export const SLOW_INDICATOR_STEP_MS = 2 * INDICATOR_STEP_MS;
