import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createProviderSnapshotManagerStub } from "../test-utils/session-stubs.js";
import { AgentManager } from "../agent/agent-manager.js";
import type {
  AgentCapabilityFlags,
  AgentClient,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
} from "../agent/agent-sdk-types.js";
import { AgentStorage } from "../agent/agent-storage.js";
import { createPaseoToolCatalog } from "../agent/tools/paseo-tools.js";
import { OWNER_DRAFT_GUIDANCE } from "./owner-drafts.js";

const CAPS: AgentCapabilityFlags = {
  supportsStreaming: false,
  supportsSessionPersistence: false,
  supportsSessionListing: false,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoning: false,
  supportsModelSelection: false,
  supportsThinkingSelection: false,
};

class StubSession implements AgentSession {
  readonly capabilities = CAPS;
  readonly provider: string;
  readonly pending = new Map<string, AgentPermissionRequest>();
  readonly responded: AgentPermissionResponse[] = [];
  private readonly listeners = new Set<(event: AgentStreamEvent) => void>();

  constructor(
    readonly id: string,
    readonly config: AgentSessionConfig,
  ) {
    this.provider = config.provider;
  }

  async run() {}
  async startTurn() {
    return { turnId: `${this.id}-turn` };
  }
  async *stream(): AsyncGenerator<AgentStreamEvent> {}
  async interrupt() {}
  async close() {}
  subscribe(listener: (event: AgentStreamEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  requestPermission(requestId: string) {
    const request: AgentPermissionRequest = {
      id: requestId,
      provider: this.provider,
      name: "Bash",
      kind: "tool",
      title: "Approve Bash",
      input: { command: "echo hi" },
    };
    this.pending.set(requestId, request);
    for (const listener of this.listeners) {
      listener({ type: "permission_requested", provider: this.provider, request });
    }
  }
  getPendingPermissions() {
    return Array.from(this.pending.values());
  }
  async respondToPermission(_requestId: string, response: AgentPermissionResponse) {
    this.responded.push(response);
  }
  getRuntimeInfo() {
    return { provider: this.provider, sessionId: this.id, model: null, modeId: null };
  }
  async getAvailableModes() {
    return [];
  }
  async getCurrentMode() {
    return null;
  }
  async setMode() {}
  describePersistence() {
    return null;
  }
}

class StubClient implements AgentClient {
  readonly capabilities = CAPS;
  readonly sessions: StubSession[] = [];
  readonly provider = "claude";
  async isAvailable() {
    return { available: true };
  }
  async createSession(config: AgentSessionConfig) {
    const session = new StubSession(`session-${this.sessions.length + 1}`, { ...config });
    this.sessions.push(session);
    return session;
  }
  async resumeSession(): Promise<AgentSession> {
    throw new Error("not implemented");
  }
  async fetchCatalog() {
    return { models: [], modes: [] };
  }
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function createHarness() {
  const logger = createTestLogger();
  const workdir = await mkdtemp(join(tmpdir(), "hidden-chats-tools-"));
  const agentStorage = new AgentStorage(join(workdir, "agents"), logger);
  const client = new StubClient();
  const agentManager = new AgentManager({
    clients: { claude: client },
    registry: agentStorage,
    logger,
  });
  const providers = createProviderSnapshotManagerStub();
  providers.listRegisteredProviderIds.mockReturnValue(["claude"]);
  providers.hasProvider.mockImplementation((provider) => provider === "claude");
  providers.resolveCreateConfig.mockImplementation((input) =>
    Promise.resolve({ modeId: input.requestedMode, providerOptions: input.providerOptions }),
  );
  cleanups.push(async () => {
    await agentManager.flush();
    await agentStorage.flush();
    await rm(workdir, { recursive: true, force: true });
  });

  const spawn = (opts: { parentId?: string; hidden?: boolean } = {}) =>
    agentManager.createAgent({ provider: "claude", cwd: workdir }, undefined, {
      workspaceId: "wks_1",
      labels: opts.parentId ? { [PARENT_AGENT_ID_LABEL]: opts.parentId } : {},
      ...(opts.hidden ? { hiddenFromAgents: true } : {}),
    });

  const enqueued: string[] = [];
  const agentMessages = {
    enqueue: async (message: { recipientId: string; messageId: string }) => {
      enqueued.push(message.recipientId);
      return {
        status: "queued",
        messageId: message.messageId,
        activeTurnBehavior: "queue",
        guidance: "Queued.",
        dispatched: new Promise(() => {}),
      };
    },
  };

  const catalogFor = (callerAgentId?: string) =>
    createPaseoToolCatalog({
      agentManager,
      agentStorage,
      providerSnapshotManager: providers.manager,
      callerAgentId,
      agentMessages: () => agentMessages as never,
      workspaceRegistry: { get: async () => null } as never,
      agentSubscriptions: () =>
        ({
          subscribe: async () => ({ id: "sub-1" }),
          unsubscribe: async () => true,
          isSubscribed: () => false,
          listBySubscriber: async () => [],
        }) as never,
      ensureWorkspaceForCreate: async () => "wks_1",
      logger,
    });

  return { agentManager, agentStorage, client, spawn, catalogFor, enqueued };
}

describe("agent tools and hidden chats", () => {
  it("answers 'not found' for a hidden chat's id and prefix, and lists leave it out", async () => {
    const h = await createHarness();
    const visible = await h.spawn();
    const hidden = await h.spawn({ hidden: true });
    const tools = h.catalogFor(visible.id);

    await expect(tools.executeTool("get_agent_status", { agentId: hidden.id })).rejects.toThrow(
      `Agent ${hidden.id} not found`,
    );
    await expect(
      tools.executeTool("get_agent_status", { agentId: hidden.id.slice(0, 8) }),
    ).rejects.toThrow(/not found/);
    const listed = await tools.executeTool("list_agents", {});
    expect(JSON.stringify(listed.structuredContent)).not.toContain(hidden.id);
    expect(JSON.stringify(listed.structuredContent)).toContain(visible.id);
  });

  it("cuts a hidden parent's link and restores it when shown again", async () => {
    const h = await createHarness();
    const parent = await h.spawn();
    const child = await h.spawn({ parentId: parent.id });
    const tools = h.catalogFor(child.id);

    await h.agentManager.setHiddenFromAgents(parent.id, true);
    const hiddenStatus = await tools.executeTool("get_agent_status", { agentId: child.id });
    expect(JSON.stringify(hiddenStatus.structuredContent)).not.toContain(parent.id);

    await h.agentManager.setHiddenFromAgents(parent.id, false);
    const shownStatus = await tools.executeTool("get_agent_status", { agentId: parent.id });
    expect(JSON.stringify(shownStatus.structuredContent)).toContain(parent.id);
    const childStatus = await tools.executeTool("get_agent_status", { agentId: child.id });
    expect(JSON.stringify(childStatus.structuredContent)).toContain(parent.id);
  });

  it("a hidden chat's subagents start hidden and get its messages", async () => {
    const h = await createHarness();
    const hidden = await h.spawn({ hidden: true });
    const created = await h.catalogFor(hidden.id).executeTool("create_agent", {
      provider: "claude/default",
      title: "Child",
      initialPrompt: "Hi",
    });
    const childId = (created.structuredContent as { agentId: string }).agentId;
    expect(h.agentStorage.isHiddenFromAgents(childId)).toBe(true);

    await h.catalogFor(hidden.id).executeTool("send_agent_prompt", {
      agentId: childId,
      prompt: "go on",
    });
    expect(h.enqueued).toEqual([childId]);
  });

  it("a hidden chat's message to a visible chat waits as an owner draft", async () => {
    const h = await createHarness();
    const visible = await h.spawn();
    const hidden = await h.spawn({ hidden: true });
    const tools = h.catalogFor(hidden.id);

    const first = await tools.executeTool("send_agent_prompt", {
      agentId: visible.id,
      prompt: "one",
    });
    await tools.executeTool("send_agent_prompt", { agentId: visible.id, prompt: "two" });
    expect(h.enqueued).toEqual([]);
    expect(first.structuredContent).toMatchObject({ guidance: OWNER_DRAFT_GUIDANCE });
    const drafts = h.agentManager.getAgent(visible.id)?.ownerDrafts ?? [];
    expect(drafts.map((draft) => draft.text)).toEqual(["one", "two"]);
    expect((await h.agentStorage.get(visible.id))?.ownerDrafts).toHaveLength(2);

    await h.agentManager.takeOwnerDrafts(visible.id, [drafts[0].id]);
    expect(h.agentManager.getAgent(visible.id)?.ownerDrafts?.map((draft) => draft.text)).toEqual([
      "two",
    ]);
  });

  it("a hidden chat's answer to a visible chat's prompt waits as an owner draft", async () => {
    const h = await createHarness();
    const visible = await h.spawn();
    const hidden = await h.spawn({ hidden: true });
    const session = h.client.sessions[0];
    session.requestPermission("perm-1");

    await h.catalogFor(hidden.id).executeTool("respond_to_permission", {
      agentId: visible.id,
      requestId: "perm-1",
      response: { behavior: "allow" },
    });
    expect(session.responded).toEqual([]);
    expect(h.agentManager.getAgent(visible.id)?.ownerDrafts?.map((draft) => draft.text)).toEqual([
      "Allow",
    ]);
  });
});
