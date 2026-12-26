import { describe, expect, it } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { StoredAgentRecord } from "../../agent-storage.js";
import { HistoryBackfill, INDEX_SIZE_LIMIT_BYTES, type BackfillDeps } from "./backfill.js";

function record(id: string, fields: Partial<StoredAgentRecord> = {}): StoredAgentRecord {
  return {
    id,
    provider: "claude",
    cwd: "/tmp",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    labels: {},
    metadata: {},
    lastStatus: "closed",
    persistence: { provider: "claude", sessionId: `session-${id}` },
    ...fields,
  } as StoredAgentRecord;
}

function harness(records: StoredAgentRecord[], overrides: Partial<BackfillDeps> = {}) {
  const imported: string[] = [];
  const outcomes = new Map<string, string>();
  let busy = false;
  let bytes = 0;
  const backfill = new HistoryBackfill({
    listRecords: async () => records,
    attempted: () => new Set(outcomes.keys()),
    record: (agentId, outcome) => outcomes.set(agentId, outcome),
    importHistory: async (agentId) => {
      imported.push(agentId);
      if (agentId === "broken") throw new Error("provider history missing");
    },
    isBusy: () => busy,
    enabled: () => true,
    indexBytes: () => bytes,
    logger: createTestLogger(),
    ...overrides,
  });
  return {
    backfill,
    imported,
    outcomes,
    setBusy: (value: boolean) => (busy = value),
    setBytes: (value: number) => (bytes = value),
  };
}

describe("HistoryBackfill", () => {
  it("reads only stored chats of a token-free provider that have no history, newest first", async () => {
    const h = harness([
      record("old", { updatedAt: "2026-01-01T00:00:00Z" }),
      record("new", { updatedAt: "2026-06-01T00:00:00Z", provider: "codex" }),
      record("omp", { updatedAt: "2026-03-01T00:00:00Z", provider: "omp" }),
      record("opencode", { provider: "opencode" }),
      record("internal", { internal: true }),
      record("no-session", { persistence: null }),
      record("has-history"),
    ]);
    await h.backfill.plan(new Set(["has-history"]));
    expect(h.backfill.pending()).toBe(3);
    while (await h.backfill.step()) {
      // Read them all.
    }
    expect(h.imported).toEqual(["new", "omp", "old"]);
    expect(h.backfill.getState()).toBe("done");
  });

  it("waits while an agent works, and tries a failing chat once", async () => {
    const h = harness([record("broken")]);
    await h.backfill.plan(new Set());
    h.setBusy(true);
    expect(await h.backfill.step()).toBe(false);
    expect(h.imported).toEqual([]);
    h.setBusy(false);
    expect(await h.backfill.step()).toBe(true);
    expect(h.outcomes.get("broken")).toBe("failed");
    await h.backfill.plan(new Set());
    expect(h.backfill.pending()).toBe(0);
  });

  it("stops at the size limit and when turned off", async () => {
    let enabled = true;
    const h = harness([record("a"), record("b")], { enabled: () => enabled });
    await h.backfill.plan(new Set());
    h.setBytes(INDEX_SIZE_LIMIT_BYTES);
    expect(await h.backfill.step()).toBe(false);
    expect(h.backfill.getState()).toBe("size_limit");
    expect(h.backfill.pending()).toBe(0);
    h.setBytes(0);
    enabled = false;
    expect(await h.backfill.step()).toBe(false);
    expect(h.backfill.getState()).toBe("off");
    enabled = true;
    expect(await h.backfill.step()).toBe(true);
    expect(h.imported).toEqual(["a"]);
  });
});
