import path from "node:path";
import { expect, onTestFinished, test } from "vitest";

import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { TestAgentStorage } from "../test-utils/agent-storage.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import type { StoredAgentRecord } from "./agent-storage.js";

const MAIN_ID = "00000000-0000-4000-8000-000000000516";
const HANDLE = { provider: "codex", sessionId: "old-session" };

/**
 * Every field a stored chat has, each with a value that differs from what a new chat starts with.
 * `Required` makes a new field of the record a type error here until it has a value.
 */
function fullRecord(
  cwd: string,
  persistence: StoredAgentRecord["persistence"],
): Required<StoredAgentRecord> {
  return {
    id: MAIN_ID,
    provider: "codex",
    cwd,
    workspaceId: "workspace-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    lastActivityAt: "2026-01-02T00:00:00.000Z",
    lastUserMessageAt: "2026-01-01T12:00:00.000Z",
    title: "Storage manager",
    labels: { role: "main", topic: "storage" },
    metadata: { plugin: { key: "value" } },
    lastStatus: "closed",
    resumeOnStartup: true,
    stoppedByRestart: true,
    lastModeId: "full-access",
    config: {
      modeId: "full-access",
      model: "gpt-5.4",
      thinkingOptionId: "high",
      systemPrompt: "Be brief.",
      toolPolicy: { preapproved: [], unmatched: "deny" },
    },
    launchEnv: { STORAGE: "sqlite" },
    runtimeInfo: { provider: "codex", sessionId: "old-session", model: "gpt-5.4" },
    controls: [],
    lastCapabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
    lastAvailableModes: [{ id: "old-mode", label: "Old mode" }],
    lastCommands: [{ name: "old", description: "Old", argumentHint: "", kind: "command" }],
    persistence,
    previousSessions: [{ provider: "claude", sessionId: "older-session" }],
    sessionMetrics: [{ label: "Context", value: "12%" }],
    lastError: "The last turn failed",
    lastSettledTurnId: "turn-1",
    requiresAttention: true,
    attentionReason: "finished",
    attentionTimestamp: "2026-01-02T00:00:00.000Z",
    awaitingAnswer: true,
    internal: false,
    openQuestions: [
      {
        id: "Q1",
        label: "Q1",
        title: "Storage",
        body: "SQLite or Postgres?",
        pick: "SQLite",
        askedAt: "2026-01-02T00:00:00.000Z",
      },
    ],
    ownerTodos: [{ id: "todo-1", text: "Buy a disk", listedAt: "2026-01-02T00:00:00.000Z" }],
    ownerTodosDone: ["read the plan"],
    runResults: [
      { id: "run-1", label: "C1", exitCode: 0, lines: ["ok"], at: "2026-01-02T00:00:00.000Z" },
    ],
    pausedAt: "2026-01-02T00:00:00.000Z",
    pausedBy: MAIN_ID,
    hiddenFromAgents: true,
    ownerDrafts: [{ id: "draft-1", text: "Send this", createdAt: "2026-01-02T00:00:00.000Z" }],
    background: true,
    archivedAt: null,
    archivedQueueIds: ["message-1"],
    owner: { kind: "daemon", daemonId: "daemon-1", executionId: "execution-1" },
    firstUserMessage: "Plan the storage.",
    lastAssistantMessage: "Which one?",
    draft: { text: "Half a", attachments: [], revision: 2, updatedAt: 1, updatedBy: "phone" },
    draftHistory: [{ id: "old-draft", createdAt: 1, text: "Older", attachments: [] }],
  };
}

/** What the opened provider session reports itself, so it replaces the stored value. */
const FROM_THE_SESSION = {
  persistence: expect.objectContaining({ provider: "codex" }),
  runtimeInfo: expect.objectContaining({ provider: "codex", model: "gpt-5.4" }),
  controls: expect.any(Array),
  lastCapabilities: expect.objectContaining({ supportsStreaming: true }),
  lastAvailableModes: expect.any(Array),
  lastStatus: "idle",
  // It opened, so the last failure no longer stands.
  lastError: undefined,
};

/** Stores the record, opens its chat as a restarted daemon does, and reads the record back. */
async function reopen(persistence: StoredAgentRecord["persistence"]) {
  const root = await createTempDir("stored-record-restore-");
  onTestFinished(() => removeTempDir(root));
  const logger = createTestLogger();
  const storage = new TestAgentStorage(path.join(root, "agents"), logger);
  const before = fullRecord(root, persistence);
  await storage.upsert(before);
  const { draft, draftHistory } = before;
  await storage.mutateDraft(MAIN_ID, () => ({ fields: { draft, draftHistory }, result: null }));
  const manager = new AgentManager({
    clients: { codex: createTestAgentClient("codex") },
    registry: storage,
    logger,
  });
  await manager.loadAgentFromRecord(MAIN_ID);
  await manager.flush();
  await storage.flush();
  const after = await storage.get(MAIN_ID);
  await manager.closeAgent(MAIN_ID);
  await storage.flush();
  return { before, after };
}

test.each([
  ["without a provider session", null],
  ["with its provider session", HANDLE],
])("a stored chat opened %s keeps every field of its record", async (_name, persistence) => {
  const { before, after } = await reopen(persistence);
  expect(after).toEqual({ ...before, ...FROM_THE_SESSION });
});
