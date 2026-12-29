import { describe, expect, test } from "vitest";
import { KEEP_MS, ROLLUP_AFTER_MS, SpendLedger } from "./ledger.js";

const START = Date.UTC(2026, 11, 1, 9, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function newLedger(nowMs = START): SpendLedger {
  return new SpendLedger(null, nowMs);
}

function observe(ledger: SpendLedger, totalUsd: number | undefined, nowMs: number, agentId = "a") {
  return ledger.observeTotal({ agentId, totalUsd, nowMs, createdAtMs: START });
}

describe("SpendLedger.observeTotal", () => {
  test("counts the difference between running totals", () => {
    const ledger = newLedger();
    expect(observe(ledger, 1, START)).toBe(1);
    expect(observe(ledger, 1.5, START + MINUTE)).toBe(0.5);
    // The same total again (another state event) adds nothing.
    expect(observe(ledger, 1.5, START + 2 * MINUTE)).toBe(0);
    expect(ledger.spentSince("a", START)).toBe(1.5);
  });

  test("a counter reset counts the new total once, never a negative amount", () => {
    const ledger = newLedger();
    observe(ledger, 4, START);
    // New session, compaction or restart: the total starts over.
    expect(observe(ledger, 0.25, START + MINUTE)).toBe(0.25);
    expect(observe(ledger, 0.75, START + 2 * MINUTE)).toBe(0.5);
    expect(ledger.spentSince("a", START)).toBe(4.75);
  });

  test("a zero or missing total counts nothing and keeps the last real total", () => {
    const ledger = newLedger();
    observe(ledger, 2, START);
    // A crashed Claude run reports zero.
    expect(observe(ledger, 0, START + MINUTE)).toBe(0);
    expect(observe(ledger, undefined, START + MINUTE)).toBe(0);
    expect(observe(ledger, 2.5, START + 2 * MINUTE)).toBe(0.5);
    expect(ledger.spentSince("a", START)).toBe(2.5);
  });

  test("a chat older than the ledger takes its first total as its base", () => {
    const ledger = newLedger();
    const created = START - 10 * HOUR;
    expect(
      ledger.observeTotal({ agentId: "old", totalUsd: 40, nowMs: START, createdAtMs: created }),
    ).toBe(0);
    expect(
      ledger.observeTotal({
        agentId: "old",
        totalUsd: 41,
        nowMs: START + MINUTE,
        createdAtMs: created,
      }),
    ).toBe(1);
    expect(ledger.spentSince("old", 0)).toBe(1);
  });

  test("a reloaded ledger keeps the last total, so a restart counts nothing twice", () => {
    const ledger = newLedger();
    observe(ledger, 3, START);
    const reloaded = new SpendLedger(JSON.parse(JSON.stringify(ledger.toJSON())), START + HOUR);
    expect(observe(reloaded, 3, START + HOUR)).toBe(0);
    expect(observe(reloaded, 3.5, START + HOUR + MINUTE)).toBe(0.5);
    expect(reloaded.spentSince("a", 0)).toBe(3.5);
  });
});

describe("SpendLedger.report", () => {
  test("splits today from the week and counts chats with no cost as unknown", () => {
    const ledger = newLedger(START - 3 * 24 * HOUR);
    const weekStart = START - 3 * 24 * HOUR;
    const todayStart = START;
    ledger.observeTotal({
      agentId: "a",
      totalUsd: 2,
      nowMs: weekStart + HOUR,
      createdAtMs: weekStart,
    });
    ledger.observeTotal({ agentId: "a", totalUsd: 5, nowMs: START + HOUR, createdAtMs: weekStart });
    ledger.observeTurnEnd({ agentId: "silent", nowMs: START + HOUR });
    ledger.observeTurnEnd({ agentId: "silent-before", nowMs: weekStart + 2 * HOUR });

    const report = ledger.report({ todayStartMs: todayStart, weekStartMs: weekStart });
    expect(report.chats).toEqual([
      { agentId: "a", workspaceId: undefined, todayUsd: 3, weekUsd: 5 },
    ]);
    expect(report.unknownToday).toBe(1);
    expect(report.unknownWeek).toBe(2);
  });

  test("a chat that later reports a cost is no longer unknown", () => {
    const ledger = newLedger();
    ledger.observeTurnEnd({ agentId: "a", nowMs: START + MINUTE });
    observe(ledger, 1, START + 2 * MINUTE);
    expect(ledger.report({ todayStartMs: START, weekStartMs: START }).unknownToday).toBe(0);
  });
});

describe("SpendLedger.compact", () => {
  test("merges minute buckets older than two days into hours and keeps the sums", () => {
    const ledger = newLedger();
    observe(ledger, 1, START + 5 * MINUTE);
    observe(ledger, 3, START + 40 * MINUTE);
    observe(ledger, 4, START + 2 * HOUR);
    const now = START + ROLLUP_AFTER_MS + 90 * MINUTE;
    expect(ledger.compact(now)).toBe(true);
    const buckets = ledger.toJSON().agents["a"]?.buckets;
    expect(buckets).toEqual([
      [START, 3],
      [START + 2 * HOUR, 1],
    ]);
    expect(ledger.spentSince("a", 0)).toBe(4);
  });

  test("drops buckets past 35 days, and a chat gone quiet with them", () => {
    const ledger = newLedger();
    observe(ledger, 2, START);
    ledger.observeTurnEnd({ agentId: "b", nowMs: START });
    ledger.compact(START + KEEP_MS + HOUR);
    expect(ledger.spentSince("a", 0)).toBe(0);
    expect(ledger.toJSON().agents).toEqual({});
  });
});
