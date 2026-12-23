import { join } from "node:path";
import { afterEach, expect, test } from "vitest";

import { createTestAgentMessages } from "../test-utils/agent-messages.js";
import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager } from "../agent/agent-manager.js";
import { TestAgentStorage as AgentStorage } from "../test-utils/agent-storage.js";
import { COPY_BLOCKED_MESSAGE } from "../agent/ask-agent.js";
import { ProviderSnapshotManager } from "../agent/provider-snapshot-manager.js";
import { createPaseoToolCatalog } from "../agent/tools/paseo-tools.js";
import type {
  AgentClient,
  AgentLaunchContext,
  AgentPermissionResponse,
  AgentPersistenceHandle,
  AgentPromptInput,
  AgentRunResult,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
  ForkedNativeSession,
} from "../agent/agent-sdk-types.js";
import { createMakeSideTopicChat } from "./make-chat.js";
import { SideTopicsService } from "./side-topics-service.js";

const CAPABILITIES = {
  supportsStreaming: false,
  supportsSessionPersistence: true,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: false,
} as const;

/** A provider session that answers every turn with its session id and turn number. */
class EchoSession implements AgentSession {
  readonly provider = "codex" as const;
  readonly capabilities = CAPABILITIES;
  readonly prompts: string[] = [];
  private readonly subscribers = new Set<(event: AgentStreamEvent) => void>();
  private turn = 0;

  constructor(
    readonly id: string,
    readonly config: Partial<AgentSessionConfig>,
  ) {}

  async run(): Promise<AgentRunResult> {
    throw new Error("run is not used by the manager");
  }

  async startTurn(prompt: AgentPromptInput): Promise<{ turnId: string }> {
    this.prompts.push(typeof prompt === "string" ? prompt : JSON.stringify(prompt));
    const turnId = `turn-${++this.turn}`;
    const turn = this.turn;
    setImmediate(() => {
      this.emit({ type: "turn_started", provider: this.provider, turnId });
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: { type: "assistant_message", text: `answer ${turn} from ${this.id}` },
      });
      this.emit({ type: "turn_completed", provider: this.provider, turnId });
    });
    return { turnId };
  }

  private emit(event: AgentStreamEvent): void {
    for (const callback of this.subscribers) callback(event);
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {}

  async getRuntimeInfo() {
    return { provider: this.provider, sessionId: this.id, model: null, modeId: null };
  }

  async getAvailableModes() {
    return [];
  }

  async getCurrentMode() {
    return this.config.modeId ?? null;
  }

  async setMode(): Promise<void> {}

  getPendingPermissions() {
    return [];
  }

  async respondToPermission(_id: string, _response: AgentPermissionResponse): Promise<void> {}

  describePersistence(): AgentPersistenceHandle {
    return { provider: this.provider, sessionId: this.id, metadata: { cwd: this.config.cwd } };
  }

  async interrupt(): Promise<void> {
    this.emit({
      type: "turn_canceled",
      provider: this.provider,
      reason: "interrupted",
      turnId: `turn-${this.turn}`,
    });
  }

  async close(): Promise<void> {}
}

class ForkingClient implements AgentClient {
  readonly provider = "codex" as const;
  readonly capabilities = CAPABILITIES;
  readonly sessions = new Map<string, EchoSession>();
  readonly agentIdBySession = new Map<string, string>();
  forks = 0;
  private created = 0;

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async fetchCatalog() {
    return { models: [], modes: [] };
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSession> {
    const id = this.created++ === 0 ? "source" : `created-${this.created}`;
    const session = new EchoSession(id, config);
    this.sessions.set(id, session);
    return session;
  }

  async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    const session = new EchoSession(handle.sessionId, {
      ...(handle.metadata as Partial<AgentSessionConfig>),
      ...overrides,
    });
    this.sessions.set(session.id, session);
    if (launchContext?.agentId) this.agentIdBySession.set(session.id, launchContext.agentId);
    return session;
  }

  async forkNativeSession(handle: AgentPersistenceHandle): Promise<ForkedNativeSession> {
    const sessionId = `copy-${++this.forks}`;
    return {
      handle: { ...handle, sessionId },
      readOnlyModeId: "read-only",
      discard: async () => {},
    };
  }

  async discardNativeFork(): Promise<void> {}

  copyPrompts(n: number): string[] {
    return this.sessions.get(`copy-${n}`)?.prompts ?? [];
  }
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function scenario(options: { liveCopiesPerChat?: number } = {}) {
  const workdir = createTempDirSync("side-topics-", { cleanup: "manual" });
  const logger = createTestLogger();
  const client = new ForkingClient();
  const clients = { codex: client };
  const agentStorage = new AgentStorage(join(workdir, "agents"), logger);
  const manager = new AgentManager({ clients, registry: agentStorage, logger });
  const source = await manager.createAgent(
    { provider: "codex", cwd: workdir, title: "Food scan" },
    undefined,
    { workspaceId: undefined },
  );
  await manager.runAgent(source.id, "run the food scan tests");
  const services: SideTopicsService[] = [];
  const open = async () => {
    const service = new SideTopicsService({
      paseoHome: workdir,
      logger,
      manager,
      makeChat: createMakeSideTopicChat({ agentManager: manager, agentStorage, logger }),
      ...(options.liveCopiesPerChat ? { liveCopiesPerChat: options.liveCopiesPerChat } : {}),
    });
    await service.start();
    services.push(service);
    return service;
  };
  const service = await open();
  cleanups.push(async () => {
    for (const s of services) await s.stop();
    removeTempDirSync(workdir);
  });
  return {
    workdir,
    logger,
    client,
    clients,
    manager,
    agentStorage,
    service,
    open,
    sourceId: source.id,
  };
}

async function askAndWait(
  service: SideTopicsService,
  input: { agentId: string; topicId?: string; question: string },
) {
  const { topic, answered } = await service.ask(input);
  const done = await answered;
  if (!done) throw new Error("topic closed while answering");
  expect(done.answering).toBe(false);
  return { asked: topic, done };
}

test("a follow-up goes to the same copy, which remembers the first question", async () => {
  const { service, client, sourceId } = await scenario();

  const first = await askAndWait(service, { agentId: sourceId, question: "why so slow?" });
  const second = await askAndWait(service, {
    agentId: sourceId,
    topicId: first.done.id,
    question: "can we cut the wait?",
  });

  expect(client.forks).toBe(1);
  const prompts = client.copyPrompts(1);
  expect(prompts).toHaveLength(2);
  expect(prompts[0]).toContain("why so slow?");
  // The follow-up is the bare question: the copy already holds the first round.
  expect(prompts[1]).toBe("can we cut the wait?");
  expect(second.done.copy).toBe("live");
  expect(second.done.unread).toBe(true);
  expect(second.done.entries.map((e) => [e.kind, e.text])).toEqual([
    ["question", "why so slow?"],
    ["answer", "answer 1 from copy-1"],
    ["question", "can we cut the wait?"],
    ["answer", "answer 2 from copy-1"],
  ]);
});

test("a topic survives a daemon restart, asleep, with its talk", async () => {
  const { service, open, sourceId } = await scenario();
  const { done } = await askAndWait(service, { agentId: sourceId, question: "why so slow?" });
  await service.stop();

  const restarted = await open();

  const [topic] = restarted.list();
  expect(topic?.id).toBe(done.id);
  expect(topic?.copy).toBe("asleep");
  expect(topic?.title).toBe("Why so slow");
  expect(topic?.entries.map((e) => e.kind)).toEqual(["question", "answer"]);
});

test("a fourth live topic in one chat puts the topic asked longest ago to sleep", async () => {
  const { service, sourceId } = await scenario();
  const topics = [];
  for (const question of ["one?", "two?", "three?"]) {
    topics.push((await askAndWait(service, { agentId: sourceId, question })).done);
  }

  await askAndWait(service, { agentId: sourceId, question: "four?" });

  const byId = new Map(service.list().map((t) => [t.id, t]));
  expect(byId.get(topics[0]!.id)?.copy).toBe("asleep");
  expect(byId.get(topics[0]!.id)?.entries.at(-1)?.kind).toBe("notice");
  expect(byId.get(topics[1]!.id)?.copy).toBe("live");
  expect(byId.get(topics[2]!.id)?.copy).toBe("live");
  expect(service.list().filter((t) => t.copy === "live")).toHaveLength(3);
});

test("a sleeping topic's next question makes a fresh copy and hands it the earlier talk", async () => {
  const { service, client, open, sourceId } = await scenario();
  const { done } = await askAndWait(service, { agentId: sourceId, question: "why so slow?" });
  await service.stop();
  const restarted = await open();

  const again = await askAndWait(restarted, {
    agentId: sourceId,
    topicId: done.id,
    question: "is it faster now?",
  });

  expect(client.forks).toBe(2);
  const opening = client.copyPrompts(2)[0] ?? "";
  expect(opening).toContain("You: why so slow?");
  expect(opening).toContain("Copy: answer 1 from copy-1");
  expect(opening).toContain("is it faster now?");
  expect(again.done.entries.map((e) => e.kind)).toEqual([
    "question",
    "answer",
    "notice",
    "question",
    "answer",
  ]);
  expect(again.done.entries.find((e) => e.kind === "notice")?.text).toContain(
    "1 earlier question was handed over",
  );
});

test("a side copy is refused a write but may ask another agent", async () => {
  const { service, client, manager, agentStorage, logger, clients, sourceId } = await scenario();
  await askAndWait(service, { agentId: sourceId, question: "who owns the camera code?" });
  const copyAgentId = client.agentIdBySession.get("copy-1")!;
  const providerSnapshotManager = new ProviderSnapshotManager({ logger, extraClients: clients });
  const agentMessages = createTestAgentMessages({ agentManager: manager, agentStorage, logger });
  const catalog = createPaseoToolCatalog({
    agentManager: manager,
    agentStorage,
    providerSnapshotManager,
    logger,
    agentMessages: () => agentMessages,
    sideTopicCopies: () => service,
    callerAgentId: copyAgentId,
  });

  await expect(
    catalog.tools.get("send_agent_prompt")!.handler({ agentId: sourceId, prompt: "hi" }, {}),
  ).rejects.toThrow(COPY_BLOCKED_MESSAGE);
  await expect(catalog.tools.get("create_agent")!.handler({}, {})).rejects.toThrow(
    COPY_BLOCKED_MESSAGE,
  );
  // Not the copy guard: ask_agent reaches its own handler (no ask_agent pool in this test).
  const ask = await catalog.tools
    .get("ask_agent")!
    .handler({ agentId: sourceId, question: "Q" }, {})
    .then(
      () => "",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
  expect(ask).not.toContain(COPY_BLOCKED_MESSAGE);
});

test("Make it a chat makes a new chat that starts with the side talk, and the topic links to it", async () => {
  const { service, client, manager, sourceId } = await scenario();
  const { done } = await askAndWait(service, { agentId: sourceId, question: "why so slow?" });

  const { topic, agentId } = await service.makeChat(done.id);

  expect(agentId).not.toBe(sourceId);
  expect(manager.getAgent(agentId)).not.toBeNull();
  expect(topic.status).toBe("moved");
  expect(topic.movedToAgentId).toBe(agentId);
  expect(topic.copy).toBe("asleep");
  const chatPrompts = [...client.sessions.values()]
    .filter((s) => s.id.startsWith("created-"))
    .flatMap((s) => s.prompts);
  const talkPrompt = chatPrompts.find((p) => p.includes("The side talk:")) ?? "";
  expect(talkPrompt).toContain("You: why so slow?");
  expect(talkPrompt).toContain("Copy: answer 1 from copy-1");
  await expect(
    service.ask({ agentId: sourceId, topicId: done.id, question: "more?" }),
  ).rejects.toThrow("moved to its own chat");
});

test("closing a topic deletes it and its copy", async () => {
  const { service, open, sourceId } = await scenario();
  const { done } = await askAndWait(service, { agentId: sourceId, question: "why so slow?" });

  await service.close(done.id);

  expect(service.list()).toEqual([]);
  expect(service.isCopy("anything")).toBe(false);
  await service.stop();
  expect((await open()).list()).toEqual([]);
});

test("Send to chat asks a live copy for a short note; an asleep topic uses its last answer", async () => {
  const { service, open, sourceId } = await scenario();
  const { done } = await askAndWait(service, { agentId: sourceId, question: "why so slow?" });

  const live = await service.summary(done.id);
  expect(live).toBe("From “Why so slow”: answer 2 from copy-1");

  await service.stop();
  const restarted = await open();
  expect(await restarted.summary(done.id)).toBe("From “Why so slow”: answer 1 from copy-1");
});
