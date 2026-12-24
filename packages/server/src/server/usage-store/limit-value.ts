import type {
  UsageStoreLimitStep,
  UsageStoreLimitValue,
} from "@getpaseo/protocol/usage-store/schemas";

/**
 * What one point (1%) of a login's week limit buys, step by step: the list-price dollars that login
 * spent while its limit rose by at least one point. Logins are never added up: two plan sizes pay a
 * different amount per point, so a sum would move whenever work moves between them. Week limits only:
 * the 5-hour one drains while it fills, so its rise says nothing about dollars. See
 * docs/usage-page.md.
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
  /** "Max 20x"; empty when the store does not know it. */
  plan: string;
  window: string;
  usedPct: number;
  /** NaN when unknown. */
  resetsAtMs: number;
}

/** List-price dollars of one login's requests to one model in the hour that starts at `hourMs`. */
export interface HourSpend {
  hourMs: number;
  model: string;
  /** The label of `LimitSnapshot.account`; empty when unknown. */
  account: string;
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

/** Dollars per hour; an hour without a request has no entry. */
type HourCosts = Map<number, number>;

function addCost(costs: HourCosts, row: HourSpend): void {
  costs.set(row.hourMs, (costs.get(row.hourMs) ?? 0) + row.costUsd);
}

/** Run time inside each hour, all runs on the limit's models added up. No run names its login. */
function runTimeByHour(limit: WeekLimit, runs: readonly RunSpan[]): Map<number, number> {
  const hours = new Map<number, number>();
  for (const run of runs) {
    if (!fillsLimit(limit, run.model)) continue;
    let atMs = run.startedMs;
    while (atMs < run.endedMs) {
      const hourMs = Math.floor(atMs / HOUR_MS) * HOUR_MS;
      const nextMs = Math.min(hourMs + HOUR_MS, run.endedMs);
      hours.set(hourMs, (hours.get(hourMs) ?? 0) + nextMs - atMs);
      atMs = nextMs;
    }
  }
  return hours;
}

/** Each login's readings, oldest first; two providers reading it at once count once, the fuller. */
function readingsByLogin(
  limit: WeekLimit,
  snapshots: readonly LimitSnapshot[],
): Map<string, LimitSnapshot[]> {
  const logins = new Map<string, Map<number, LimitSnapshot>>();
  for (const snapshot of snapshots) {
    if (snapshot.window !== limit.window) continue;
    if (planOfProvider(snapshot.provider) !== limit.plan) continue;
    let byTime = logins.get(snapshot.account);
    if (!byTime) {
      byTime = new Map();
      logins.set(snapshot.account, byTime);
    }
    const other = byTime.get(snapshot.atMs);
    if (!other || snapshot.usedPct > other.usedPct) byTime.set(snapshot.atMs, snapshot);
  }
  return new Map(
    [...logins].map(([account, byTime]) => [
      account,
      [...byTime.values()].sort((a, b) => a.atMs - b.atMs),
    ]),
  );
}

/** A lower reading, or one after the window ended, starts a new window. */
function isReset(before: LimitSnapshot, now: LimitSnapshot): boolean {
  return now.usedPct < before.usedPct || now.atMs >= before.resetsAtMs;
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

function stepsOfLogin(
  readings: readonly LimitSnapshot[],
  costs: HourCosts | undefined,
  runTime: ReadonlyMap<number, number>,
): UsageStoreLimitStep[] {
  const steps: UsageStoreLimitStep[] = [];
  let before = readings[0]!;
  let open = openStep(before.atMs);
  for (const now of readings.slice(1)) {
    const last = before;
    before = now;
    // This stretch's rise is unknown, so its dollars count nowhere.
    if (isReset(last, now)) {
      open = openStep(now.atMs);
      continue;
    }
    open.points += now.usedPct - last.usedPct;
    // The rise from the 14:00 reading to the 15:00 one is the work of the hour that starts at 14:00.
    for (let hourMs = last.atMs; hourMs < now.atMs; hourMs += HOUR_MS) {
      const costUsd = costs?.get(hourMs);
      if (costUsd !== undefined) open.costUsd = (open.costUsd ?? 0) + costUsd;
      open.runMs += runTime.get(hourMs) ?? 0;
    }
    if (open.points < 1) continue;
    steps.push({
      startMs: open.startMs,
      endMs: now.atMs,
      costUsd: open.costUsd === null ? null : round(open.costUsd, 2),
      points: round(open.points, 2),
      leftPct: round(Math.max(0, 100 - now.usedPct), 1),
      agents: round(open.runMs / (now.atMs - open.startMs), 1),
    });
    open = openStep(now.atMs);
  }
  return steps;
}

/** One entry per week limit with readings, also when it never rose. */
export function computeLimitValue(
  snapshots: readonly LimitSnapshot[],
  spend: readonly HourSpend[],
  runs: readonly RunSpan[],
): UsageStoreLimitValue[] {
  // Per plan: one email address can be a Claude login and a ChatGPT one.
  const logins: Record<Plan, Map<string, { atMs: number; name: string }>> = {
    claude: new Map(),
    chatgpt: new Map(),
  };
  for (const { provider, account, plan: name, atMs } of snapshots) {
    const plan = planOfProvider(provider);
    if (!plan) continue;
    const known = logins[plan].get(account);
    if (!known || (name && (!known.name || atMs > known.atMs))) {
      logins[plan].set(account, { atMs, name });
    }
  }

  const values: UsageStoreLimitValue[] = [];
  for (const limit of WEEK_LIMITS) {
    const readings = readingsByLogin(limit, snapshots);
    if (readings.size === 0) continue;
    const costs = new Map<string, HourCosts>();
    const unknown: HourCosts = new Map();
    let paid = false;
    let loginKnown = false;
    for (const row of spend) {
      if (planOfModel(row.model) !== limit.plan) continue;
      paid = true;
      loginKnown ||= row.account !== "";
      if (!fillsLimit(limit, row.model)) continue;
      // A login nobody reads the limit of has no rise to stand against, like one without a name.
      if (row.account === "" || !logins[limit.plan].has(row.account)) {
        addCost(unknown, row);
        continue;
      }
      let loginCosts = costs.get(row.account);
      if (!loginCosts) {
        loginCosts = new Map();
        costs.set(row.account, loginCosts);
      }
      addCost(loginCosts, row);
    }
    const runTime = runTimeByHour(limit, runs);
    values.push({
      limit: limit.limit,
      // COMPAT(limitValuePooled): added in fork build 2026-12-24, remove after 2027-06-24. Apps from
      // before `logins` need the field; empty, because the pooled number they drew was wrong.
      steps: [],
      // A store from before the login was recorded: every rise would read as unrecorded.
      logins:
        paid && !loginKnown
          ? []
          : [...readings].map(([account, loginReadings]) => ({
              account,
              plan: logins[limit.plan].get(account)?.name ?? "",
              steps: stepsOfLogin(loginReadings, costs.get(account), runTime),
            })),
      unknownLogin: [...unknown]
        .sort(([a], [b]) => a - b)
        .map(([hourMs, costUsd]) => ({ hourMs, costUsd: round(costUsd, 2) })),
    });
  }
  return values;
}
