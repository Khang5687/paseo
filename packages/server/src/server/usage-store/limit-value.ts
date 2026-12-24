import type {
  UsageStoreLimitStep,
  UsageStoreLimitValue,
} from "@getpaseo/protocol/usage-store/schemas";

/**
 * What one point (1%) of a week limit buys, step by step: list-price dollars spent while the
 * limit rose by at least one point. All logins of a plan are pooled, because no source records which
 * login a request used. Week limits only: the 5-hour one drains while it fills, so its rise says
 * nothing about dollars. See docs/usage-page.md.
 */

const HOUR_MS = 3_600_000;

type Plan = "claude" | "chatgpt";

interface WeekLimit {
  limit: UsageStoreLimitValue["limit"];
  plan: Plan;
  /** The store's full window name; two windows of one plan can end alike. */
  window: string;
  /** The models that fill it; absent when every model of the plan does. */
  models?: RegExp;
}

const WEEK_LIMITS: readonly WeekLimit[] = [
  { limit: "claude", plan: "claude", window: "week" },
  // With all of Claude's dollars, 1% of Fable would show what Opus spent.
  { limit: "fable", plan: "claude", window: "fable:week", models: /fable/ },
  { limit: "chatgpt", plan: "chatgpt", window: "week" },
];

/** One reading of one login's limit. */
export interface LimitSnapshot {
  /** The whole hour the reading belongs to; it was taken a few minutes after. */
  atMs: number;
  provider: string;
  account: string;
  window: string;
  usedPct: number;
  /** NaN when unknown. */
  resetsAtMs: number;
}

/** List-price dollars of one model's requests in the hour that starts at `hourMs`. */
export interface HourSpend {
  hourMs: number;
  model: string;
  costUsd: number;
}

export interface RunSpan {
  startedMs: number;
  endedMs: number;
  model: string;
}

/** The plan a limits provider reads. Two providers can read one login ("codex", "omp-chatgpt"). */
function planOfProvider(provider: string): Plan | null {
  if (/claude|anthropic/.test(provider)) return "claude";
  if (/chatgpt|codex/.test(provider)) return "chatgpt";
  return null;
}

const PLAN_OF_MODEL_PREFIX: Record<string, Plan> = {
  anthropic: "claude",
  "openai-codex": "chatgpt",
  codex: "chatgpt",
};

/**
 * The plan that pays for a model. "anthropic/claude-…" names its provider; a tool with one provider
 * stores the bare name. The same model from another provider (an API gateway) uses no plan.
 */
function planOfModel(model: string): Plan | null {
  const slash = model.indexOf("/");
  if (slash !== -1) return PLAN_OF_MODEL_PREFIX[model.slice(0, slash)] ?? null;
  if (model.startsWith("claude-")) return "claude";
  if (model.startsWith("gpt-")) return "chatgpt";
  return null;
}

function fillsLimit(limit: WeekLimit, model: string): boolean {
  return planOfModel(model) === limit.plan && (limit.models?.test(model) ?? true);
}

interface Hour {
  /** Null without a request. */
  costUsd: number | null;
  /** Run time inside the hour, all runs added up. */
  runMs: number;
}

function hourAt(hours: Map<number, Hour>, hourMs: number): Hour {
  let hour = hours.get(hourMs);
  if (!hour) {
    hour = { costUsd: null, runMs: 0 };
    hours.set(hourMs, hour);
  }
  return hour;
}

function hoursOfLimit(
  limit: WeekLimit,
  spend: readonly HourSpend[],
  runs: readonly RunSpan[],
  fromMs: number,
  toMs: number,
): [number, Hour][] {
  const hours = new Map<number, Hour>();
  for (const row of spend) {
    if (row.hourMs < fromMs || row.hourMs >= toMs || !fillsLimit(limit, row.model)) continue;
    const hour = hourAt(hours, row.hourMs);
    hour.costUsd = (hour.costUsd ?? 0) + row.costUsd;
  }
  for (const run of runs) {
    if (!fillsLimit(limit, run.model)) continue;
    const endMs = Math.min(run.endedMs, toMs);
    let atMs = Math.max(run.startedMs, fromMs);
    while (atMs < endMs) {
      const hourMs = Math.floor(atMs / HOUR_MS) * HOUR_MS;
      const nextMs = Math.min(hourMs + HOUR_MS, endMs);
      hourAt(hours, hourMs).runMs += nextMs - atMs;
      atMs = nextMs;
    }
  }
  return [...hours].sort(([a], [b]) => a - b);
}

/** Readings by time, oldest first; one login read by two providers counts once, the fuller one. */
function readingsOfLimit(
  limit: WeekLimit,
  snapshots: readonly LimitSnapshot[],
): [number, Map<string, LimitSnapshot>][] {
  const byTime = new Map<number, Map<string, LimitSnapshot>>();
  for (const snapshot of snapshots) {
    if (snapshot.window !== limit.window) continue;
    if (planOfProvider(snapshot.provider) !== limit.plan) continue;
    let logins = byTime.get(snapshot.atMs);
    if (!logins) {
      logins = new Map();
      byTime.set(snapshot.atMs, logins);
    }
    const other = logins.get(snapshot.account);
    if (!other || snapshot.usedPct > other.usedPct) logins.set(snapshot.account, snapshot);
  }
  return [...byTime].sort(([a], [b]) => a - b);
}

/** A lower reading, or one after the window ended, starts a new window. */
function isReset(before: LimitSnapshot, now: LimitSnapshot): boolean {
  return now.usedPct < before.usedPct || now.atMs >= before.resetsAtMs;
}

/** Mean share left over the logins whose last known window still runs. */
function leftPercent(logins: ReadonlyMap<string, LimitSnapshot>, atMs: number): number {
  let left = 0;
  let count = 0;
  for (const login of logins.values()) {
    if (login.atMs !== atMs && login.resetsAtMs <= atMs) continue;
    left += Math.max(0, 100 - login.usedPct);
    count += 1;
  }
  return count === 0 ? 0 : left / count;
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

interface OpenStep {
  startMs: number;
  /** Null until an hour with a request. */
  costUsd: number | null;
  runMs: number;
  points: number;
}

function openStep(startMs: number): OpenStep {
  return { startMs, costUsd: null, runMs: 0, points: 0 };
}

/** Null when the store has no reading of the limit. */
function stepsOfLimit(
  limit: WeekLimit,
  snapshots: readonly LimitSnapshot[],
  spend: readonly HourSpend[],
  runs: readonly RunSpan[],
): UsageStoreLimitStep[] | null {
  const readings = readingsOfLimit(limit, snapshots);
  const first = readings[0];
  const last = readings.at(-1);
  if (!first || !last) return null;
  // Dollars outside the readings have no rise to stand against, so both are cut to the same range.
  const hours = hoursOfLimit(limit, spend, runs, first[0], last[0]);
  const steps: UsageStoreLimitStep[] = [];
  const logins = new Map<string, LimitSnapshot>();
  let nextHour = 0;
  let open = openStep(first[0]);

  for (const [atMs, now] of readings) {
    let measured = false;
    for (const [account, snapshot] of now) {
      const before = logins.get(account);
      logins.set(account, snapshot);
      if (!before || isReset(before, snapshot)) continue;
      measured = true;
      open.points += snapshot.usedPct - before.usedPct;
    }
    // Each stored hour is used once, by the first reading after it: the rise from the 14:00 reading
    // to the 15:00 one is the work of the hour that starts at 14:00.
    while (nextHour < hours.length && hours[nextHour]![0] < atMs) {
      const hour = hours[nextHour]![1];
      if (hour.costUsd !== null) open.costUsd = (open.costUsd ?? 0) + hour.costUsd;
      open.runMs += hour.runMs;
      nextHour += 1;
    }
    // Only new or reset logins: this stretch's rise is unknown, so its dollars count nowhere.
    if (!measured) {
      open = openStep(atMs);
      continue;
    }
    if (open.points < 1) continue;
    steps.push({
      startMs: open.startMs,
      endMs: atMs,
      costUsd: open.costUsd === null ? null : round(open.costUsd, 2),
      points: round(open.points, 2),
      leftPct: round(leftPercent(logins, atMs), 1),
      agents: round(open.runMs / (atMs - open.startMs), 1),
    });
    open = openStep(atMs);
  }
  return steps;
}

/** One entry per week limit with readings, also when it never rose. */
export function computeLimitValue(
  snapshots: readonly LimitSnapshot[],
  spend: readonly HourSpend[],
  runs: readonly RunSpan[],
): UsageStoreLimitValue[] {
  const values: UsageStoreLimitValue[] = [];
  for (const limit of WEEK_LIMITS) {
    const steps = stepsOfLimit(limit, snapshots, spend, runs);
    if (steps) values.push({ limit: limit.limit, steps });
  }
  return values;
}
