// The scene test's maths (docs/control-board.md, "Scene (test)"). The page runs these on its own
// timings, so fps, the screen's rate and the touch delay are measured inside the page only; the app
// runs the entry summary on its own clock.

export interface FrameSummary {
  avgFps: number;
  /** The fps of the slowest 1 % of frames, averaged. */
  low1Fps: number;
  worstMs: number;
  frames: number;
}

export interface TouchSummary {
  /** 95th percentile of event-to-drawn delays over one pan. */
  p95Ms: number;
  samples: number;
}

export interface EntrySummary {
  medianMs: number;
  lastMs: number;
  count: number;
}

/** Fewer gaps than this say nothing about the screen. */
const MIN_RAF_GAPS = 10;
/** No screen runs slower; a lower reading means the page draws too slowly to see the screen. */
const MIN_SCREEN_HZ = 45;
/** A pan shorter than this is a tap, not a pan. */
const MIN_TOUCH_SAMPLES = 5;

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Nearest rank: the smallest value with at least `fraction` of the values at or below it. */
export function percentile(values: readonly number[], fraction: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(fraction * sorted.length)));
  return sorted[rank - 1];
}

/** Frame gaps in ms over a run to average fps, 1 % low and the worst frame. */
export function summarizeFrames(dts: readonly number[]): FrameSummary | null {
  const gaps = dts.filter((dt) => Number.isFinite(dt) && dt > 0);
  if (gaps.length < 2) return null;
  const sum = gaps.reduce((total, dt) => total + dt, 0);
  const slowest = [...gaps].sort((a, b) => b - a);
  const count = Math.max(1, Math.round(gaps.length * 0.01));
  const slowMean = slowest.slice(0, count).reduce((total, dt) => total + dt, 0) / count;
  return {
    avgFps: round1((1000 * gaps.length) / sum),
    low1Fps: round1(1000 / slowMean),
    worstMs: round1(slowest[0]),
    frames: gaps.length,
  };
}

/**
 * The screen's refresh rate as the page sees it: every animation-frame callback's gap, drawn or not,
 * so a 60 fps cap on a 120 Hz screen still reads 120.
 */
export function refreshRateHz(gaps: readonly number[]): number | null {
  if (gaps.length < MIN_RAF_GAPS) return null;
  const typical = median(gaps);
  if (typical === null || typical <= 0) return null;
  const hz = Math.round(1000 / typical);
  return hz < MIN_SCREEN_HZ ? null : hz;
}

export function summarizeTouch(delays: readonly number[]): TouchSummary | null {
  const valid = delays.filter((delay) => Number.isFinite(delay) && delay >= 0);
  if (valid.length < MIN_TOUCH_SAMPLES) return null;
  const p95 = percentile(valid, 0.95);
  return p95 === null ? null : { p95Ms: round1(p95), samples: valid.length };
}

export function summarizeEntries(values: readonly number[]): EntrySummary | null {
  const typical = median(values);
  if (typical === null) return null;
  return {
    medianMs: Math.round(typical),
    lastMs: Math.round(values[values.length - 1]),
    count: values.length,
  };
}
