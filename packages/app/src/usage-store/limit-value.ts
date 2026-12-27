import type {
  UsageStoreLimitLogin,
  UsageStoreLimitStep,
  UsageStoreLimitValue,
} from "@getpaseo/protocol/usage-store/schemas";

export type LimitRange = "6h" | "24h" | "7d";
export const LIMIT_RANGES: readonly LimitRange[] = ["6h", "24h", "7d"];

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const RANGE_MS: Record<LimitRange, number> = {
  "6h": 6 * HOUR_MS,
  "24h": DAY_MS,
  "7d": 7 * DAY_MS,
};
const BASELINE_MS = 7 * DAY_MS;
/** Readings are whole points, so fewer than this on either side compares rounding, not value. */
const COMPARE_MIN_POINTS = 10;

export interface LimitTotals {
  /** Recorded dollars; null when no step has any. */
  costUsd: number | null;
  /** The whole rise, also where nobody recorded what caused it. */
  points: number;
  /** Dollars per point over the steps with recorded dollars only; null without one. */
  valueUsd: number | null;
  /** The rise of those steps; less than `points` when some use was not recorded. */
  pricedPoints: number;
  leftPct: number;
  agents: number;
}

export interface LimitValueView {
  fromMs: number;
  toMs: number;
  /** Steps that end in the range, oldest first. */
  steps: readonly UsageStoreLimitStep[];
  /** All steps together; null with none. */
  totals: LimitTotals | null;
  /** The range's recorded dollars per point against the 7 days before it, in percent; null when too few. */
  changePct: number | null;
}

function sumSteps(steps: readonly UsageStoreLimitStep[]): LimitTotals | null {
  const last = steps.at(-1);
  if (!last) return null;
  let costUsd: number | null = null;
  let points = 0;
  let pricedPoints = 0;
  let agentMs = 0;
  let lengthMs = 0;
  for (const step of steps) {
    // Unknown dollars are not $0: such a rise stays out of the average on both sides.
    if (step.costUsd !== null) {
      costUsd = (costUsd ?? 0) + step.costUsd;
      pricedPoints += step.points;
    }
    points += step.points;
    agentMs += step.agents * (step.endMs - step.startMs);
    lengthMs += step.endMs - step.startMs;
  }
  return {
    costUsd,
    points,
    valueUsd: costUsd === null ? null : costUsd / pricedPoints,
    pricedPoints,
    leftPct: last.leftPct,
    agents: agentMs / lengthMs,
  };
}

/**
 * One range of a login's steps, up to the last whole hour: the store has one reading an hour. The
 * average is all recorded dollars over the points they paid for, never the mean of the bars: a step
 * of one point would weigh as much as a step of nine.
 */
export function viewLimitValue(
  steps: readonly UsageStoreLimitStep[],
  range: LimitRange,
  nowMs: number,
): LimitValueView {
  const toMs = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
  const fromMs = toMs - RANGE_MS[range];
  const shown = steps.filter((step) => step.endMs > fromMs);
  const before = steps.filter((step) => step.endMs <= fromMs && step.endMs > fromMs - BASELINE_MS);
  const totals = sumSteps(shown);
  const baseline = sumSteps(before);
  let changePct: number | null = null;
  if (
    totals?.valueUsd != null &&
    baseline?.valueUsd &&
    totals.pricedPoints >= COMPARE_MIN_POINTS &&
    baseline.pricedPoints >= COMPARE_MIN_POINTS
  ) {
    changePct = Math.round((totals.valueUsd / baseline.valueUsd - 1) * 100);
  }
  return { fromMs, toMs, steps: shown, totals, changePct };
}

/** Fewer lost dollars than this share of a range are not worth a line. */
const UNKNOWN_LOGIN_MIN_SHARE = 0.05;

export interface LimitLoginView {
  login: UsageStoreLimitLogin;
  view: LimitValueView;
}

export interface LimitLoginsView {
  /** Never added up: a point of one plan pays for more than a point of another. */
  logins: LimitLoginView[];
  /** Dollars of the range without a known login; null when they are 5% or less. */
  unknownUsd: number | null;
}

/** One range of a limit, login by login; the most recorded dollars in the range first. */
export function viewLimitLogins(
  { logins = [], unknownLogin = [] }: UsageStoreLimitValue,
  range: LimitRange,
  nowMs: number,
): LimitLoginsView {
  const views = logins.map((login) => ({ login, view: viewLimitValue(login.steps, range, nowMs) }));
  const spent = ({ view }: LimitLoginView) => view.totals?.costUsd ?? 0;
  views.sort((a, b) => spent(b) - spent(a));
  const toMs = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
  const fromMs = toMs - RANGE_MS[range];
  let unknownUsd = 0;
  for (const { hourMs, costUsd } of unknownLogin) {
    if (hourMs >= fromMs && hourMs < toMs) unknownUsd += costUsd;
  }
  const allUsd = views.reduce((sum, view) => sum + spent(view), unknownUsd);
  return {
    logins: views,
    unknownUsd: unknownUsd > allUsd * UNKNOWN_LOGIN_MIN_SHARE ? unknownUsd : null,
  };
}

/** Both axes have this many gaps, so they share their grid lines. */
const AXIS_GAPS = 4;
/** A step this many times the average is cut off at the top, so it does not flatten the others. */
const OUTLIER_FACTOR = 3;
/** Room a dollar label needs above its bar. */
const LABEL_WIDTH = 40;
const MIN_BAR_HEIGHT = 2;
/** A bar's room in hours. Each divides the hours of every range it is used for. */
const SLOT_HOURS = [1, 2, 3, 4, 6, 12, 24] as const;
/** Below this a bar and its gap run together, so neighbours share one bar. */
const MIN_SLOT_WIDTH = 6;

/** The step a bar stands for, or several neighbours as one. */
export interface LimitBarStep extends LimitTotals {
  startMs: number;
  endMs: number;
}

export interface LimitBar {
  step: LimitBarStep;
  x: number;
  width: number;
  /** Null when the step's dollars are unknown: there is no bar to draw, only a place to press. */
  height: number | null;
  /** The value is above the axis; the bar stops at the top and its label says the value. */
  cut: boolean;
  labelled: boolean;
  /** The line of running agents: its level from the step's start to its end. */
  line: { fromX: number; toX: number; y: number };
}

export interface LimitChart {
  bars: LimitBar[];
  /** Axis values from the bottom line to the top one. */
  dollarTicks: number[];
  agentTicks: number[];
}

/** The smallest round step that reaches `max` in `AXIS_GAPS` gaps. */
function axisTicks(max: number, wholeSteps: boolean): number[] {
  const raw = max > 0 ? max / AXIS_GAPS : 1;
  const size = 10 ** Math.floor(Math.log10(raw));
  let step = size * 10;
  for (const factor of [1, 2, 2.5, 5]) {
    if (factor * size >= raw && (!wholeSteps || Number.isInteger(factor * size))) {
      step = factor * size;
      break;
    }
  }
  if (wholeSteps) step = Math.max(1, step);
  return Array.from({ length: AXIS_GAPS + 1 }, (_, index) => index * step);
}

/** Neighbouring steps as one: all their dollars and points, from the first start to the last end. */
function mergeSteps(steps: readonly UsageStoreLimitStep[]): LimitBarStep {
  return { ...sumSteps(steps)!, startMs: steps[0]!.startMs, endMs: steps.at(-1)!.endMs };
}

/**
 * Places a range's steps in a plot of `width` by `height`. Every bar has the same width and stands
 * where its step ended, so quiet hours stay empty.
 */
export function layoutLimitChart(view: LimitValueView, width: number, height: number): LimitChart {
  const { steps, fromMs, toMs, totals } = view;
  const perMs = width / (toMs - fromMs);
  const slotHours = SLOT_HOURS.find((hours) => hours * HOUR_MS * perMs >= MIN_SLOT_WIDTH) ?? 24;
  const slotWidth = slotHours * HOUR_MS * perMs;
  const gap = Math.min(10, Math.max(2, slotWidth / 4));

  // Slots count back from the newest hour, which so always has a whole one.
  const bySlot = new Map<number, UsageStoreLimitStep[]>();
  for (const step of steps) {
    const slot = Math.max(0, Math.floor((toMs - step.endMs) / (slotHours * HOUR_MS)));
    const others = bySlot.get(slot);
    if (others) others.push(step);
    else bySlot.set(slot, [step]);
  }
  const drawn = [...bySlot].map(([slot, group]) => ({ slot, step: mergeSteps(group) }));

  const highest = Math.max(0, ...drawn.map(({ step }) => step.valueUsd ?? 0));
  const cap = (totals?.valueUsd ?? 0) * OUTLIER_FACTOR;
  const dollarTicks = axisTicks(Math.min(highest, cap), false);
  const agentTicks = axisTicks(Math.max(0, ...drawn.map(({ step }) => step.agents)), true);
  const topUsd = dollarTicks[AXIS_GAPS]!;
  const topAgents = agentTicks[AXIS_GAPS]!;

  const bars = drawn.map(({ slot, step }): LimitBar => {
    const { valueUsd } = step;
    return {
      step,
      x: width - (slot + 1) * slotWidth + gap / 2,
      width: slotWidth - gap,
      height:
        valueUsd === null
          ? null
          : Math.max(MIN_BAR_HEIGHT, Math.min(1, valueUsd / topUsd) * height),
      cut: valueUsd !== null && valueUsd > topUsd,
      labelled: false,
      line: {
        fromX: (Math.max(step.startMs, fromMs) - fromMs) * perMs,
        toX: (Math.min(step.endMs, toMs) - fromMs) * perMs,
        y: height - (step.agents / topAgents) * height,
      },
    };
  });
  // Every bar's label or none, so a missing one never reads as a missing bar. A cut bar needs its
  // label either way, unless the cut bar before it is too close.
  const allFit = slotWidth >= LABEL_WIDTH;
  let lastLabelX = Number.NEGATIVE_INFINITY;
  for (const bar of bars) {
    if (bar.height === null) continue;
    const center = bar.x + bar.width / 2;
    bar.labelled = allFit || (bar.cut && center - lastLabelX >= LABEL_WIDTH);
    if (bar.labelled) lastLabelX = center;
  }
  return { bars, dollarTicks, agentTicks };
}

/** The bar at `x`, or the nearest one: bars in a week are too thin to hit. */
export function nearestBar(bars: readonly LimitBar[], x: number): number | null {
  let nearest: number | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const [index, bar] of bars.entries()) {
    const away = Math.max(bar.x - x, x - (bar.x + bar.width), 0);
    if (away < distance) {
      nearest = index;
      distance = away;
    }
  }
  return nearest;
}

export interface TimeTick {
  atMs: number;
  kind: "hour" | "day";
}

/**
 * Times to name under the chart, on this device's clock: every 2nd hour for 6 hours, every 6th for
 * a day, and the noon of each day for a week, so a day's name sits under its middle.
 */
export function timeTicks(range: LimitRange, fromMs: number, toMs: number): TimeTick[] {
  const start = new Date(fromMs);
  const everyHours = { "6h": 2, "24h": 6, "7d": 24 }[range];
  const firstHour = range === "7d" ? 12 : 0;
  const kind = range === "7d" ? "day" : "hour";
  const ticks: TimeTick[] = [];
  for (let hour = firstHour; ; hour += everyHours) {
    // From calendar parts, so a clock change moves the tick with the clock.
    const atMs = new Date(start.getFullYear(), start.getMonth(), start.getDate(), hour).getTime();
    if (atMs > toMs) return ticks;
    if (atMs >= fromMs) ticks.push({ atMs, kind });
  }
}

/** "$0", "$25", "$2.50", "$1,000": an axis value, with cents only when the axis steps in them. */
export function formatAxisDollars(value: number, stepUsd: number): string {
  if (Number.isInteger(stepUsd)) return `$${value.toLocaleString("en-US")}`;
  return `$${value.toFixed(2)}`;
}
