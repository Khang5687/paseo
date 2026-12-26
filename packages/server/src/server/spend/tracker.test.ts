import { readFile } from "node:fs/promises";
import { join } from "node:path";
import pino from "pino";
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import {
  resolveSpendWarningConfig,
  SPEND_WARNING_DEFAULTS,
  type ResolvedSpendWarningConfig,
} from "@getpaseo/protocol/spend/schemas";
import type { ManagedAgent } from "../agent/agent-manager.js";
import { SpendTracker, type SpendWarningEvent } from "./tracker.js";

const START = Date.UTC(2026, 11, 1, 9, 0, 0);
const MINUTE = 60_000;

let home: string;
let now: number;
let config: ResolvedSpendWarningConfig;
let warnings: SpendWarningEvent[];

function agent(
  totalCostUsd: number | undefined,
  lifecycle: ManagedAgent["lifecycle"] = "running",
): ManagedAgent {
  return {
    id: "chat-1",
    workspaceId: "ws-1",
    lifecycle,
    internal: false,
    createdAt: new Date(START),
    config: { title: "Paseo manager" },
    lastUsage: totalCostUsd === undefined ? undefined : { totalCostUsd },
  } as unknown as ManagedAgent;
}

function newTracker(projectId = "project-1"): SpendTracker {
  return new SpendTracker({
    paseoHome: home,
    logger: pino({ level: "silent" }),
    agents: { subscribe: () => () => {} },
    getConfig: () => config,
    projectIdForWorkspace: async () => projectId,
    onWarning: (event) => warnings.push(event),
    now: () => now,
    saveDelayMs: 60 * 60_000,
  });
}

async function settle(): Promise<void> {
  await setImmediate();
}

beforeEach(async () => {
  home = await createTempDir("spend-tracker-", { cleanup: "manual" });
  now = START;
  config = resolveSpendWarningConfig(undefined);
  warnings = [];
});

afterEach(async () => {
  await removeTempDir(home);
});

describe("spend warning settings", () => {
  test("default to on, $5 in 60 minutes, nothing muted", () => {
    expect(resolveSpendWarningConfig(undefined)).toEqual({
      enabled: true,
      amountUsd: 5,
      windowMinutes: 60,
      mutedProjectIds: [],
    });
    expect(resolveSpendWarningConfig({ amountUsd: 2 })).toEqual({
      ...SPEND_WARNING_DEFAULTS,
      amountUsd: 2,
    });
  });
});

describe("SpendTracker warning", () => {
  test("fires once when a chat passes the limit inside the window, then not again in it", async () => {
    const tracker = newTracker();
    await tracker.start();
    tracker.observe(agent(2));
    now += 10 * MINUTE;
    tracker.observe(agent(4.5));
    await settle();
    expect(warnings).toEqual([]);

    now += 10 * MINUTE;
    tracker.observe(agent(6.2));
    await settle();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      agentId: "chat-1",
      title: "Paseo manager",
      spentUsd: 6.2,
      windowMinutes: 60,
    });

    now += 10 * MINUTE;
    tracker.observe(agent(12));
    await settle();
    expect(warnings).toHaveLength(1);

    // A window after the first warning, the chat can warn again.
    now += 60 * MINUTE;
    tracker.observe(agent(18));
    await settle();
    expect(warnings).toHaveLength(2);
    await tracker.close();
  });

  test("spend outside the rolling window does not count", async () => {
    const tracker = newTracker();
    await tracker.start();
    tracker.observe(agent(4));
    now += 61 * MINUTE;
    tracker.observe(agent(8));
    await settle();
    expect(warnings).toEqual([]);
    await tracker.close();
  });

  test("a muted project and the off switch send nothing", async () => {
    config = { ...config, mutedProjectIds: ["project-1"] };
    const muted = newTracker();
    await muted.start();
    muted.observe(agent(9));
    await settle();
    expect(warnings).toEqual([]);
    await muted.close();

    config = { ...SPEND_WARNING_DEFAULTS, enabled: false };
    const off = newTracker();
    await off.start();
    now += 2 * 60 * MINUTE;
    off.observe(agent(20));
    await settle();
    expect(warnings).toEqual([]);
    await off.close();
  });

  test("the one-per-window rule survives a restart", async () => {
    const first = newTracker();
    await first.start();
    first.observe(agent(9));
    await settle();
    expect(warnings).toHaveLength(1);
    await first.close();
    const saved = JSON.parse(await readFile(join(home, "spend.json"), "utf8"));
    expect(saved.agents["chat-1"].warnedAt).toBe(START);

    now += 10 * MINUTE;
    const second = newTracker();
    await second.start();
    // After a restart the provider's count starts over: the new total counts in full.
    second.observe(agent(3));
    await settle();
    expect(second.spentSince("chat-1", START)).toBe(12);
    expect(warnings).toHaveLength(1);
    await second.close();
  });

  test("a chat that ends turns without ever reporting a cost is unknown, not $0", async () => {
    const tracker = newTracker();
    await tracker.start();
    tracker.observe(agent(undefined, "running"));
    tracker.observe(agent(undefined, "idle"));
    const report = tracker.report({ todayStartMs: START, weekStartMs: START });
    expect(report.chats).toEqual([]);
    expect(report.unknownToday).toBe(1);
    await tracker.close();
  });
});
