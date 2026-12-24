import { expect, test } from "vitest";
import {
  computeLimitValue,
  type HourSpend,
  type LimitSnapshot,
  type RunSpan,
} from "./limit-value.js";

const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 20);
const at = (hour: number) => START + hour * HOUR;

function reading(
  hour: number,
  usedPct: number,
  rest: Partial<Omit<LimitSnapshot, "atMs" | "usedPct">> = {},
): LimitSnapshot {
  return {
    atMs: at(hour),
    usedPct,
    provider: "omp-claude",
    account: "one",
    plan: "Max 20x",
    window: "week",
    resetsAtMs: at(100),
    ...rest,
  };
}

const OPUS = "anthropic/claude-opus-5-6";

function spend(hour: number, costUsd: number, model = OPUS, account = "one"): HourSpend {
  return { hourMs: at(hour), model, account, costUsd };
}

function valueOf(
  limit: string,
  snapshots: LimitSnapshot[],
  hours: HourSpend[] = [],
  runs: RunSpan[] = [],
) {
  return computeLimitValue(snapshots, hours, runs).find((value) => value.limit === limit);
}

/** The steps of login "one", or of another. */
function stepsOf(
  limit: string,
  snapshots: LimitSnapshot[],
  hours: HourSpend[] = [],
  runs: RunSpan[] = [],
  account = "one",
) {
  const logins = valueOf(limit, snapshots, hours, runs)?.logins;
  return logins?.find((login) => login.account === account)?.steps;
}

test("a step closes at the first reading a full point up, with every dollar since the last one", () => {
  const steps = stepsOf(
    "claude",
    [reading(0, 10), reading(1, 10.4), reading(2, 11.5), reading(3, 13.5)],
    [spend(0, 20), spend(1, 25), spend(2, 80), spend(3, 999)],
  );
  expect(steps).toEqual([
    { startMs: at(0), endMs: at(2), costUsd: 45, points: 1.5, leftPct: 88.5, agents: 0 },
    { startMs: at(2), endMs: at(3), costUsd: 80, points: 2, leftPct: 86.5, agents: 0 },
  ]);
});

test("the rise from one reading to the next belongs to the hour that starts at the first", () => {
  const steps = stepsOf(
    "claude",
    [reading(14, 10), reading(15, 12), reading(16, 13)],
    [spend(13, 1), spend(14, 20), spend(15, 300), spend(16, 4000)],
  );
  expect(steps?.map((step) => [step.startMs, step.costUsd, step.points])).toEqual([
    [at(14), 20, 2],
    [at(15), 300, 1],
  ]);
});

test("dollars from before the first reading and after the last one count nowhere", () => {
  const steps = stepsOf(
    "claude",
    [reading(5, 10), reading(6, 12)],
    [spend(4, 500), spend(5, 30), spend(6, 700)],
  );
  expect(steps?.map((step) => step.costUsd)).toEqual([30]);
});

test("two logins 4x apart keep one flat value each while work moves between them", () => {
  // Whole hours on one login, then both, then the other: points per hour of each.
  const rises = [
    [4, 0],
    [2, 3],
    [1, 8],
    [0, 12],
    [3, 0],
    [0, 4],
  ] as const;
  const worth = { big: 32, small: 8 };
  const used = { big: 10, small: 10 };
  const both = (hour: number) => [
    reading(hour, used.big, { account: "big" }),
    reading(hour, used.small, { account: "small", plan: "Max 5x" }),
  ];
  const snapshots = both(0);
  const hours: HourSpend[] = [];
  for (const [hour, [big, small]] of rises.entries()) {
    if (big) hours.push(spend(hour, big * worth.big, OPUS, "big"));
    if (small) hours.push(spend(hour, small * worth.small, OPUS, "small"));
    used.big += big;
    used.small += small;
    snapshots.push(...both(hour + 1));
  }
  const value = valueOf("claude", snapshots, hours)!;
  const perPoint = value.logins!.map(({ account, plan, steps }) => [
    account,
    plan,
    steps.map((step) => step.costUsd! / step.points),
  ]);
  expect(perPoint).toEqual([
    ["big", "Max 20x", [32, 32, 32, 32]],
    ["small", "Max 5x", [8, 8, 8, 8]],
  ]);
  // An app from before logins gets no pooled number.
  expect(value.steps).toEqual([]);
});

test("each login has its own rise, dollars and share left", () => {
  const snapshots = [
    reading(0, 10),
    reading(0, 50, { account: "two" }),
    reading(1, 12),
    reading(1, 53, { account: "two" }),
  ];
  const hours = [spend(0, 60), spend(0, 24, OPUS, "two")];
  const step = { startMs: at(0), endMs: at(1), agents: 0 };
  expect(stepsOf("claude", snapshots, hours)).toEqual([
    { ...step, costUsd: 60, points: 2, leftPct: 88 },
  ]);
  expect(stepsOf("claude", snapshots, hours, [], "two")).toEqual([
    { ...step, costUsd: 24, points: 3, leftPct: 47 },
  ]);
});

test("a rise in an hour where only another login worked has unknown dollars", () => {
  const steps = stepsOf(
    "claude",
    [reading(0, 10), reading(1, 12)],
    [spend(0, 60, OPUS, "two"), spend(0, 5, OPUS, "")],
  );
  expect(steps?.map((step) => step.costUsd)).toEqual([null]);
});

test("dollars without a login, or of one without readings, are set apart per hour", () => {
  const value = valueOf(
    "claude",
    [reading(0, 10), reading(2, 12)],
    [
      spend(1, 3, OPUS, ""),
      spend(0, 60),
      spend(0, 5, OPUS, ""),
      spend(0, 7, "anthropic/claude-haiku-5-5", "elsewhere"),
      spend(0, 100, "openai-codex/gpt-6.3-astra", ""),
    ],
  );
  expect(value?.unknownLogin).toEqual([
    { hourMs: at(0), costUsd: 12 },
    { hourMs: at(1), costUsd: 3 },
  ]);
  expect(value?.logins?.[0]?.steps.map((step) => step.costUsd)).toEqual([60]);
});

test("a login read before its Fable window is known there too", () => {
  const window = "fable:week";
  const value = valueOf(
    "fable",
    [reading(0, 10, { account: "two" }), reading(0, 10, { window }), reading(1, 12, { window })],
    [spend(0, 9, "anthropic/claude-fable-5-2", "two")],
  );
  expect(value?.unknownLogin).toEqual([]);
});

test("a plan whose requests never name a login has no logins to show; an idle plan has", () => {
  const snapshots = [
    reading(0, 10),
    reading(1, 12),
    reading(0, 10, { provider: "codex", account: "gpt" }),
    reading(1, 12, { provider: "codex", account: "gpt" }),
  ];
  const hours = [spend(0, 60, OPUS, "")];
  expect(valueOf("claude", snapshots, hours)?.logins).toEqual([]);
  expect(valueOf("chatgpt", snapshots, hours)?.logins).toHaveLength(1);
});

test("the plan name is the newest one known, also on readings from before it was stored", () => {
  const value = valueOf("claude", [
    reading(2, 12, { plan: "Max 20x" }),
    reading(0, 10, { plan: "" }),
    reading(1, 11, { plan: "Max 5x" }),
    reading(3, 13, { plan: "" }),
  ]);
  expect(value?.logins?.map((login) => login.plan)).toEqual(["Max 20x"]);
});

test("one email with a Claude and a ChatGPT login keeps both apart", () => {
  const snapshots = [
    reading(0, 10),
    reading(1, 12),
    reading(0, 10, { provider: "codex", plan: "plus" }),
    reading(1, 13, { provider: "codex", plan: "plus" }),
  ];
  const hours = [spend(0, 60), spend(0, 3, "openai-codex/gpt-6.3-astra")];
  const shown = (limit: string) =>
    valueOf(limit, snapshots, hours)?.logins?.map(({ plan, steps }) => [plan, steps[0]?.costUsd]);
  expect(shown("claude")).toEqual([["Max 20x", 60]]);
  expect(shown("chatgpt")).toEqual([["plus", 3]]);
});

test("a reset drops that stretch's dollars with its unknown rise", () => {
  const steps = stepsOf(
    "claude",
    [reading(0, 98), reading(1, 3), reading(2, 5)],
    [spend(0, 400), spend(1, 60)],
  );
  expect(steps).toEqual([
    { startMs: at(1), endMs: at(2), costUsd: 60, points: 2, leftPct: 95, agents: 0 },
  ]);
});

test("a reading above the last one is still a reset once that window ended", () => {
  const steps = stepsOf("claude", [
    reading(0, 10, { resetsAtMs: at(3) }),
    reading(5, 40),
    reading(6, 42),
  ]);
  expect(steps?.map((step) => step.points)).toEqual([2]);
});

test("a gap in the readings is one long step with all of its dollars", () => {
  const steps = stepsOf(
    "claude",
    [reading(0, 10), reading(1, 11), reading(12, 21)],
    [spend(0, 40), spend(3, 100), spend(9, 200)],
  );
  expect(steps?.map((step) => [step.startMs, step.endMs, step.costUsd, step.points])).toEqual([
    [at(0), at(1), 40, 1],
    [at(1), at(12), 300, 10],
  ]);
});

test("a rise without any request has unknown dollars; one free request makes it $0", () => {
  const readings = [reading(0, 10), reading(1, 14), reading(2, 15), reading(4, 18)];
  const runs = [{ startedMs: at(0), endedMs: at(1), model: "anthropic/claude-opus-5-6" }];
  const steps = stepsOf(
    "claude",
    readings,
    [spend(0, 5, "openai-codex/gpt-6.3-astra"), spend(1, 0), spend(3, 7)],
    runs,
  );
  expect(steps?.map((step) => [step.costUsd, step.points])).toEqual([
    [null, 4],
    [0, 1],
    // One of its two hours is recorded.
    [7, 3],
  ]);
});

test("Fable's rise is unknown when only other Claude models have requests", () => {
  const window = "fable:week";
  const steps = stepsOf(
    "fable",
    [reading(0, 10, { window }), reading(1, 12, { window })],
    [spend(0, 30)],
  );
  expect(steps?.map((step) => step.costUsd)).toEqual([null]);
});

test("two windows whose names end alike stay apart, and Fable's counts only Fable's dollars", () => {
  const snapshots = [
    reading(0, 10),
    reading(0, 10, { window: "fable:week" }),
    reading(0, 10, { window: "5h" }),
    reading(1, 12),
    reading(1, 60, { window: "fable:week" }),
    reading(1, 90, { window: "5h" }),
  ];
  const hours = [spend(0, 30), spend(0, 7, "anthropic/claude-fable-5-2")];
  const sums = (limit: string) =>
    stepsOf(limit, snapshots, hours)?.map((step) => [step.costUsd, step.points]);
  expect(sums("claude")).toEqual([[37, 2]]);
  expect(sums("fable")).toEqual([[7, 50]]);
});

test("one login read by two providers counts once", () => {
  const steps = stepsOf(
    "chatgpt",
    [
      reading(0, 10, { provider: "codex" }),
      reading(0, 10, { provider: "omp-chatgpt" }),
      reading(1, 13, { provider: "codex" }),
      reading(1, 13, { provider: "omp-chatgpt" }),
      // Only one of the two could be read this hour.
      reading(2, 14, { provider: "codex" }),
      reading(3, 16, { provider: "omp-chatgpt" }),
    ],
    [0, 1, 2].map((hour) => spend(hour, 9, "openai-codex/gpt-6.3-astra")),
  );
  expect(steps?.map((step) => [step.costUsd, step.points, step.leftPct])).toEqual([
    [9, 3, 87],
    [9, 1, 86],
    [9, 2, 84],
  ]);
});

test("a Claude login read under two provider names counts once, next to another login", () => {
  const steps = stepsOf(
    "claude",
    [
      reading(0, 10),
      reading(0, 10, { provider: "claude" }),
      reading(0, 50, { account: "two" }),
      reading(1, 13),
      reading(1, 13, { provider: "claude" }),
      reading(1, 51, { account: "two" }),
    ],
    [spend(0, 80)],
  );
  expect(steps?.map((step) => [step.costUsd, step.points, step.leftPct])).toEqual([[80, 3, 87]]);
});

test("only a plan's own models count for it, not the same model from an API gateway", () => {
  const snapshots = [
    reading(0, 10),
    reading(1, 12),
    reading(0, 10, { provider: "codex" }),
    reading(1, 12, { provider: "codex" }),
  ];
  const hours = [
    spend(0, 1, "anthropic/claude-opus-5-6"),
    spend(0, 2, "claude-sonnet-5-6"),
    spend(0, 4, "mwapi/claude-opus-5-5"),
    spend(0, 8, "openai-codex/gpt-6.3-astra"),
    spend(0, 16, "gpt-5.6-terra"),
    spend(0, 32, "kiro/amazon-ergo"),
  ];
  expect(stepsOf("claude", snapshots, hours)?.[0]?.costUsd).toBe(3);
  expect(stepsOf("chatgpt", snapshots, hours)?.[0]?.costUsd).toBe(24);
});

test("agents running is the mean over the step, of runs on the plan's models", () => {
  const steps = stepsOf(
    "claude",
    [reading(0, 10), reading(2, 12)],
    [],
    [
      { startedMs: at(-3), endedMs: at(1), model: OPUS },
      { startedMs: at(0.5), endedMs: at(9), model: OPUS },
      { startedMs: at(0), endedMs: at(2), model: "openai-codex/gpt-6.3-astra" },
    ],
  );
  // One hour of the first run and one and a half of the second, over two hours.
  expect(steps?.[0]?.agents).toBe(1.3);
});

test("a limit that never rose is there with no steps; one without readings is not", () => {
  expect(computeLimitValue([reading(0, 10), reading(1, 10)], [spend(0, 5)], [])).toEqual([
    {
      limit: "claude",
      steps: [],
      logins: [{ account: "one", plan: "Max 20x", steps: [] }],
      unknownLogin: [],
    },
  ]);
});
