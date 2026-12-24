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
    compactTurn: true,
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
    elsewhereQuestions: [
      { label: "Q2", line: "❓ Q2 - Port?", agentId: MAIN_ID, title: "Main chat" },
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
  // The restart ended the `/compact`; a chat never opens compacting.
  compactTurn: undefined,
};

/** What a switch replaces: the provider, its session and its settings. */
const FROM_THE_TARGET = {
  provider: "claude",
  config: expect.not.objectContaining({ modeId: "full-access" }),
  lastModeId: null,
  persistence: expect.objectContaining({ provider: "claude" }),
  previousSessions: [
    { provider: "claude", sessionId: "older-session" },
    expect.objectContaining({ provider: "codex" }),
  ],
  runtimeInfo: expect.objectContaining({ provider: "claude" }),
  controls: expect.any(Array),
  lastCapabilities: expect.objectContaining({ supportsStreaming: true }),
  lastAvailableModes: expect.any(Array),
  lastCommands: undefined,
  sessionMetrics: undefined,
  lastStatus: "idle",
  lastError: undefined,
  compactTurn: undefined,
  updatedAt: expect.any(String),
  lastActivityAt: expect.any(String),
};

/** Stores the record, runs `act` on a manager that just started, and reads the record back. */
async function recordAfter(
  persistence: StoredAgentRecord["persistence"],
  act: (manager: AgentManager) => Promise<unknown>,
  whileTargetOpens?: (manager: AgentManager) => Promise<unknown>,
) {
  const root = await createTempDir("stored-record-restore-");
  onTestFinished(() => removeTempDir(root));
  const logger = createTestLogger();
  const storage = new TestAgentStorage(path.join(root, "agents"), logger);
  const before = fullRecord(root, persistence);
  await storage.upsert(before);
  const { draft, draftHistory } = before;
  await storage.mutateDraft(MAIN_ID, () => ({ fields: { draft, draftHistory }, result: null }));
  const manager: AgentManager = new AgentManager({
    clients: {
      codex: createTestAgentClient("codex"),
      claude: createTestAgentClient("claude", {
        beforeCreateSession: async () => {
          await whileTargetOpens?.(manager);
        },
      }),
    },
    registry: storage,
    logger,
  });
  await act(manager);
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
  const { before, after } = await recordAfter(persistence, (manager) =>
    manager.loadAgentFromRecord(MAIN_ID),
  );
  expect(after).toEqual({ ...before, ...FROM_THE_SESSION });
});

test.each<[string, (manager: AgentManager) => Promise<unknown>]>([
  ["an open chat", (manager) => manager.loadAgentFromRecord(MAIN_ID)],
  ["a chat not opened since the daemon started", async () => {}],
  [
    "a chat that was closed",
    async (manager) => {
      await manager.loadAgentFromRecord(MAIN_ID);
      await manager.closeAgent(MAIN_ID);
    },
  ],
])("a provider switch of %s keeps every field that is the chat's own", async (_name, prepare) => {
  const late = { id: "run-2", label: "C2", exitCode: 1, lines: [], at: "2026-01-03T00:00:00.000Z" };
  const { before, after } = await recordAfter(
    HANDLE,
    async (manager) => {
      await prepare(manager);
      await manager.switchAgentProvider(MAIN_ID, {
        toProvider: "claude",
        prompt: "Go on here.",
        messageId: "message-2",
      });
    },
    // A run that ends while the target opens must not be lost either.
    (manager) => manager.addRunResult(MAIN_ID, late),
  );
  expect(after).toEqual({
    ...before,
    ...FROM_THE_TARGET,
    runResults: [...before.runResults, late],
  });
});
