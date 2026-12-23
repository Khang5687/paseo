import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  nat,
  record as recordOf,
} from "fast-check";
import { describe, expect, test } from "vitest";
import { getParentAgentIdFromLabels, PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";

import { createTempDirSync } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage, type StoredAgentRecord } from "./agent-storage.js";
import {
  archiveAgentCommand,
  cancelAgentRunCommand,
  detachAgentCommand,
  setAgentModeCommand,
  unarchiveAgentCommand,
  type UnarchiveAgentDependencies,
  updateAgentCommand,
  type LifecycleAgentSnapshot,
  type LifecycleAgentManager,
  type LifecycleAgentStorage,
} from "./lifecycle-command.js";

const NO_WORKSPACES: Pick<
  UnarchiveAgentDependencies,
  "getWorkspace" | "restoreWorkspace" | "isDirectory"
> = {
  getWorkspace: async () => null,
  restoreWorkspace: async () => {},
  isDirectory: async () => true,
};

test("unarchiving a chat brings back the subagents its archive took along", async () => {
  const logger = createTestLogger();
  const storage = new AgentStorage(createTempDirSync("unarchive-subagents-"), logger);
  const manager = new AgentManager({ clients: {}, registry: storage, logger });
  await storage.upsert(storedAgent("main"));
  await storage.upsert({
    ...storedAgent("helper"),
    labels: { [PARENT_AGENT_ID_LABEL]: "main" },
  });
  await storage.upsert({
    ...storedAgent("helper-of-helper"),
    labels: { [PARENT_AGENT_ID_LABEL]: "helper" },
  });
  await storage.upsert({
    ...storedAgent("archived-before"),
    labels: { [PARENT_AGENT_ID_LABEL]: "main" },
    archivedAt: "2026-05-10T09:30:00.000Z",
  });
  await manager.archiveSnapshot("main", "2026-05-10T10:00:00.000Z");
  expect((await storage.listActive()).map((agent) => agent.id)).toEqual([]);

  await unarchiveAgentCommand(
    { agentManager: manager, agentStorage: storage, ...NO_WORKSPACES },
    "main",
  );

  expect((await storage.listActive()).map((agent) => agent.id).sort()).toEqual([
    "helper",
    "helper-of-helper",
    "main",
  ]);
});

interface ChatInTree {
  /** Picks one earlier chat as the parent; 0 makes it a chat of its own. */
  parent: number;
  /** Whether the owner archived this chat himself, before the big archive. */
  archivedBefore: boolean;
  /** Whether it was still open when its parent was archived, so the cascade let it go on alone. */
  detached: boolean;
  /** The provider refuses to restore it. */
  refuses: boolean;
}

test("rule: unarchiving a chat brings back every subagent its archive took, and only those", async () => {
  await assertProperty(
    asyncProperty(
      array(
        recordOf<ChatInTree>({
          parent: nat({ max: 6 }),
          archivedBefore: constantFrom(false, false, true),
          detached: constantFrom(false, false, true),
          refuses: constantFrom(false, false, false, true),
        }),
        { minLength: 1, maxLength: 8 },
      ),
      boolean(),
      async (chats, listNewestFirst) => {
        const ARCHIVED_BEFORE = "2026-05-10T09:30:00.000Z";
        const ARCHIVED_WITH_MAIN = "2026-05-10T10:00:00.000Z";
        const wentWithMain = new Set(["main"]);
        const refusing = new Set<string>();
        const records: StoredAgentRecord[] = [
          { ...storedAgent("main"), archivedAt: ARCHIVED_WITH_MAIN },
        ];
        for (const [index, chat] of chats.entries()) {
          const id = `chat-${index}`;
          const parent = records[chat.parent - 1] ?? null;
          const stillLinked = parent && !chat.detached;
          const went = stillLinked && !chat.archivedBefore && wentWithMain.has(parent.id);
          if (went) wentWithMain.add(id);
          if (went && chat.refuses) refusing.add(id);
          let archivedAt: string | null = went ? ARCHIVED_WITH_MAIN : null;
          if (chat.archivedBefore) archivedAt = ARCHIVED_BEFORE;
          records.push({
            ...storedAgent(id),
            labels: stillLinked ? { [PARENT_AGENT_ID_LABEL]: parent.id } : {},
            archivedAt,
          });
        }
        const activeBefore = records.filter((record) => !record.archivedAt).map(({ id }) => id);
        const byId = new Map(records.map((record) => [record.id, record]));

        const result = await unarchiveAgentCommand(
          {
            agentManager: {
              notifyAgentState: () => {},
              unarchiveSnapshot: async (agentId) => {
                if (refusing.has(agentId)) throw new Error("provider refused");
                const record = byId.get(agentId)!;
                if (!record.archivedAt) return false;
                byId.set(agentId, { ...record, archivedAt: null });
                return true;
              },
            },
            agentStorage: {
              get: async (agentId) => byId.get(agentId) ?? null,
              listAll: async () => {
                const all = [...byId.values()];
                return listNewestFirst ? all.toReversed() : all;
              },
            },
            ...NO_WORKSPACES,
          },
          "main",
        );

        const active = [...byId.values()].filter((record) => !record.archivedAt);
        const expected = [...wentWithMain].filter((id) => !refusing.has(id));
        expect(active.map((record) => record.id).sort()).toEqual(
          [...activeBefore, ...expected].sort(),
        );
        expect(result.wasArchived).toBe(true);
        // The caller hears about a subagent that stayed behind.
        expect(result.warning !== null).toBe(refusing.size > 0);
      },
    ),
    { numRuns: 100, seed: 20261223 },
  );
});

class FakeLifecycleAgentStorage implements LifecycleAgentStorage {
  readonly records = new Map<string, StoredAgentRecord>();
  readonly upserts: StoredAgentRecord[] = [];

  async get(agentId: string): Promise<StoredAgentRecord | null> {
    return this.records.get(agentId) ?? null;
  }

  async upsert(record: StoredAgentRecord): Promise<void> {
    this.upserts.push(record);
    this.records.set(record.id, record);
  }
}

class FakeLifecycleAgentManager implements LifecycleAgentManager {
  readonly liveAgents = new Map<string, LifecycleAgentSnapshot>();
  readonly cancelledAgentIds: string[] = [];
  readonly archivedAgentIds: string[] = [];
  readonly closedAgentIds: string[] = [];
  readonly metadataUpdates: Array<{
    agentId: string;
    updates: { title?: string; labels?: Record<string, string> };
  }> = [];
  readonly labelUpdates: Array<{ agentId: string; labels: Record<string, string> }> = [];
  readonly notifiedAgentIds: string[] = [];
  readonly modeUpdates: Array<{ agentId: string; modeId: string }> = [];
  readonly detachedAgentIds: string[] = [];
  inFlightAgentIds = new Set<string>();
  readonly settledDuringCancellationAgentIds = new Set<string>();
  constructor(private readonly storage: FakeLifecycleAgentStorage) {}

  getAgent(agentId: string): LifecycleAgentSnapshot | null {
    return this.liveAgents.get(agentId) ?? null;
  }

  hasInFlightRun(agentId: string): boolean {
    return this.inFlightAgentIds.has(agentId);
  }

  async cancelAgentRun(agentId: string) {
    this.cancelledAgentIds.push(agentId);
    if (this.settledDuringCancellationAgentIds.delete(agentId)) {
      this.inFlightAgentIds.delete(agentId);
      return { status: "not_running" } as const;
    }
    return this.inFlightAgentIds.delete(agentId)
      ? ({ status: "settled" } as const)
      : ({ status: "not_running" } as const);
  }

  async archiveAgentForClient(agentId: string): Promise<{ archivedAt: string }> {
    this.archivedAgentIds.push(agentId);
    const archivedAt = "2026-05-10T10:00:00.000Z";
    const existing = this.storage.records.get(agentId);
    if (existing) this.storage.records.set(agentId, { ...existing, archivedAt });
    return { archivedAt };
  }

  async closeAgent(agentId: string): Promise<void> {
    this.closedAgentIds.push(agentId);
    this.liveAgents.delete(agentId);
  }

  async setLabels(agentId: string, labels: Record<string, string>): Promise<void> {
    this.labelUpdates.push({ agentId, labels });
  }

  async detachAgent(agentId: string): Promise<{
    record: StoredAgentRecord;
    live: boolean;
    previousParentAgentId: string | null;
  }> {
    this.detachedAgentIds.push(agentId);
    const existing = this.storage.records.get(agentId);
    if (!existing) {
      throw new Error(`Agent not found: ${agentId}`);
    }
    const previousParentAgentId = getParentAgentIdFromLabels(existing.labels);
    if (!previousParentAgentId) {
      return {
        record: existing,
        live: this.liveAgents.has(agentId),
        previousParentAgentId: null,
      };
    }
    const labels = { ...existing.labels };
    delete labels[PARENT_AGENT_ID_LABEL];
    const record = {
      ...existing,
      labels,
      updatedAt: "2026-05-10T10:30:00.000Z",
    };
    this.storage.records.set(agentId, record);
    return {
      record,
      live: this.liveAgents.has(agentId),
      previousParentAgentId,
    };
  }

  notifyAgentState(agentId: string): void {
    this.notifiedAgentIds.push(agentId);
  }

  async setAgentMode(agentId: string, modeId: string) {
    this.modeUpdates.push({ agentId, modeId });
    return null;
  }

  async updateAgentMetadata(
    agentId: string,
    updates: {
      title?: string;
      labels?: Record<string, string>;
    },
  ): Promise<void> {
    this.metadataUpdates.push({ agentId, updates });
  }
}

const logger = createTestLogger();

describe("agent lifecycle commands", () => {
  test("cancels only when the agent has an in-flight run", async () => {
    const storage = new FakeLifecycleAgentStorage();
    const manager = new FakeLifecycleAgentManager(storage);
    manager.liveAgents.set("agent-1", managedAgent("agent-1", "running"));
    manager.inFlightAgentIds.add("agent-1");

    const result = await cancelAgentRunCommand(
      { agentManager: manager, agentStorage: storage, logger },
      "agent-1",
    );

    expect(result).toEqual({
      cancelled: true,
    });
    expect(manager.cancelledAgentIds).toEqual(["agent-1"]);
  });

  test("accepts a stop when the run settles during cancellation", async () => {
    const storage = new FakeLifecycleAgentStorage();
    const manager = new FakeLifecycleAgentManager(storage);
    manager.liveAgents.set("agent-1", managedAgent("agent-1", "running"));
    manager.inFlightAgentIds.add("agent-1");
    manager.settledDuringCancellationAgentIds.add("agent-1");

    await expect(
      cancelAgentRunCommand({ agentManager: manager, agentStorage: storage, logger }, "agent-1"),
    ).resolves.toEqual({
      cancelled: false,
    });
  });

  test.each(["closed", "idle", "error", "running", "initializing"] as const)(
    "accepts Stop on a stored %s agent without modifying its record",
    async (lastStatus) => {
      const storage = new FakeLifecycleAgentStorage();
      const manager = new FakeLifecycleAgentManager(storage);
      const record = { ...storedAgent("agent-1"), lastStatus };
      storage.records.set("agent-1", record);
      const beforeStop = structuredClone(record);

      await expect(
        cancelAgentRunCommand({ agentManager: manager, agentStorage: storage, logger }, "agent-1"),
      ).resolves.toEqual({
        cancelled: false,
      });
      expect(manager.cancelledAgentIds).toEqual([]);
      expect(storage.upserts).toEqual([]);
      expect(storage.records.get("agent-1")).toEqual(beforeStop);
    },
  );

  test("still reports not found when no stored record exists", async () => {
    const storage = new FakeLifecycleAgentStorage();
    const manager = new FakeLifecycleAgentManager(storage);

    await expect(
      cancelAgentRunCommand(
        { agentManager: manager, agentStorage: storage, logger },
        "missing-agent",
      ),
    ).rejects.toThrow("Agent missing-agent not found");
    expect(storage.upserts).toEqual([]);
  });

  test("returns the stored record after archiving an agent", async () => {
    const storage = new FakeLifecycleAgentStorage();
    const manager = new FakeLifecycleAgentManager(storage);
    storage.records.set("agent-1", storedAgent("agent-1"));

    const result = await archiveAgentCommand(
      { agentManager: manager, agentStorage: storage, logger },
      "agent-1",
    );
    expect(result).toEqual({
      agentId: "agent-1",
      archivedAt: "2026-05-10T10:00:00.000Z",
      record: { ...storedAgent("agent-1"), archivedAt: "2026-05-10T10:00:00.000Z" },
    });
    expect(manager.archivedAgentIds).toEqual(["agent-1"]);
  });

  test("normalizes metadata updates and rejects empty updates", async () => {
    const storage = new FakeLifecycleAgentStorage();
    storage.records.set("agent-1", storedAgent("agent-1"));
    const manager = new FakeLifecycleAgentManager(storage);

    await expect(
      updateAgentCommand(
        { agentManager: manager },
        {
          agentId: "agent-1",
          name: "  Renamed agent  ",
          labels: { team: "infra" },
        },
      ),
    ).resolves.toEqual({ accepted: true, error: null });
    await expect(
      updateAgentCommand({ agentManager: manager }, { agentId: "agent-1", name: "   " }),
    ).resolves.toEqual({
      accepted: false,
      error: "Nothing to update (provide name and/or labels)",
    });

    expect(storage.upserts).toHaveLength(0);
    expect(manager.metadataUpdates).toEqual([
      {
        agentId: "agent-1",
        updates: {
          title: "Renamed agent",
          labels: { team: "infra" },
        },
      },
    ]);
  });

  test("detaches an agent by clearing only the parent relationship", async () => {
    const storage = new FakeLifecycleAgentStorage();
    storage.records.set("agent-1", {
      ...storedAgent("agent-1"),
      labels: {
        [PARENT_AGENT_ID_LABEL]: "parent-agent",
        team: "infra",
      },
    });
    const manager = new FakeLifecycleAgentManager(storage);

    await expect(detachAgentCommand({ agentManager: manager }, "agent-1")).resolves.toEqual({
      agentId: "agent-1",
      live: false,
      previousParentAgentId: "parent-agent",
      record: {
        ...storedAgent("agent-1"),
        labels: { team: "infra" },
        updatedAt: "2026-05-10T10:30:00.000Z",
      },
    });

    expect(manager.detachedAgentIds).toEqual(["agent-1"]);
  });

  test("detach is accepted when the agent is already detached", async () => {
    const storage = new FakeLifecycleAgentStorage();
    storage.records.set("agent-1", storedAgent("agent-1"));
    const manager = new FakeLifecycleAgentManager(storage);

    await expect(detachAgentCommand({ agentManager: manager }, "agent-1")).resolves.toEqual({
      agentId: "agent-1",
      live: false,
      previousParentAgentId: null,
      record: storedAgent("agent-1"),
    });
  });

  test("sets an agent mode and returns the accepted mode", async () => {
    const storage = new FakeLifecycleAgentStorage();
    const manager = new FakeLifecycleAgentManager(storage);

    await expect(
      setAgentModeCommand({ agentManager: manager }, { agentId: "agent-1", modeId: "plan" }),
    ).resolves.toEqual({ modeId: "plan", notice: null });

    expect(manager.modeUpdates).toEqual([{ agentId: "agent-1", modeId: "plan" }]);
  });
});

function managedAgent(
  id: string,
  lifecycle: LifecycleAgentSnapshot["lifecycle"],
): LifecycleAgentSnapshot {
  return {
    id,
    cwd: "/workspace/project",
    lifecycle,
  };
}

function storedAgent(id: string): StoredAgentRecord {
  return {
    id,
    provider: "codex",
    cwd: "/workspace/project",
    createdAt: "2026-05-10T09:00:00.000Z",
    updatedAt: "2026-05-10T09:00:00.000Z",
    labels: {},
    lastStatus: "closed",
    config: null,
    persistence: null,
    archivedAt: null,
  };
}
