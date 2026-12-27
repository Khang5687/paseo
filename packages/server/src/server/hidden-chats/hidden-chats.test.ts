import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@getpaseo/protocol/agent-labels";

import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import type { StoredAgentRecord } from "../agent/agent-storage.js";
import { AgentDirectory } from "../agent/directory.js";
import { projectTestStoredAgent } from "../agent/test-utils/agent-projector.js";
import type { AgentMessageDelivery } from "../agent/agent-messages/delivery.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { TestAgentStorage as AgentStorage } from "../test-utils/agent-storage.js";
import { createAgentView, scrubHiddenAgents, type AgentView } from "./agent-view.js";
import { guardHiddenChatDelivery } from "./delivery-guard.js";
import {
  hiddenAgentInRequest,
  isAgentFacingClient,
  isNewsAboutHiddenChat,
  scrubHiddenChats,
} from "./session-view.js";

const NOW = "2026-03-01T12:00:00.000Z";

let home: string;
let storage: AgentStorage;

function record(id: string, extra: Partial<StoredAgentRecord> = {}): StoredAgentRecord {
  return {
    id,
    provider: "codex",
    cwd: home,
    createdAt: NOW,
    updatedAt: NOW,
    labels: {},
    lastStatus: "idle",
    workspaceId: "wks",
    ...extra,
  };
}

const childOf = (parent: string) => ({ labels: { [PARENT_AGENT_ID_LABEL]: parent } });

beforeEach(async () => {
  home = await createTempDir("hidden-chats-", { cleanup: "manual" });
  storage = new AgentStorage(home, createTestLogger());
  // visible-parent -> hidden-child -> hidden-grandchild; hidden-child -> visible-of-hidden
  await storage.upsert(record("visible-parent"));
  await storage.upsert(
    record("hidden-child", { hiddenFromAgents: true, ...childOf("visible-parent") }),
  );
  await storage.upsert(
    record("hidden-grandchild", { hiddenFromAgents: true, ...childOf("hidden-child") }),
  );
  await storage.upsert(record("visible-of-hidden", childOf("hidden-child")));
  await storage.upsert(record("hidden-stranger", { hiddenFromAgents: true }));
});

afterEach(async () => {
  await removeTempDir(home);
});

describe("agent view", () => {
  test("an agent with no id, or a visible agent, sees no hidden chat", () => {
    for (const viewer of [undefined, "visible-parent", "visible-of-hidden"]) {
      const view = createAgentView(storage, viewer);
      expect(view.hides("hidden-child")).toBe(true);
      expect(view.hides("hidden-stranger")).toBe(true);
      expect(view.hides("visible-parent")).toBe(false);
    }
  });

  test("a hidden chat sees itself and its hidden family, not other hidden chats", () => {
    const view = createAgentView(storage, "hidden-child");
    expect(view.hides("hidden-child")).toBe(false);
    expect(view.hides("hidden-grandchild")).toBe(false);
    expect(view.hides("hidden-stranger")).toBe(true);
    expect(createAgentView(storage, "hidden-grandchild").hides("hidden-child")).toBe(false);
  });

  test("showing a chat again makes it visible with its old links", async () => {
    const stored = await storage.get("hidden-child");
    await storage.upsert({ ...stored!, hiddenFromAgents: undefined });
    const view = createAgentView(storage, "visible-parent");
    expect(view.hides("hidden-child")).toBe(false);
    expect(storage.peekLabels("hidden-child")).toEqual({
      [PARENT_AGENT_ID_LABEL]: "visible-parent",
    });
  });

  test("the hidden flag survives a daemon restart", async () => {
    const reloaded = new AgentStorage(home, createTestLogger());
    await reloaded.initialize();
    expect(reloaded.isHiddenFromAgents("hidden-child")).toBe(true);
    expect(reloaded.isHiddenFromAgents("visible-parent")).toBe(false);
    expect(reloaded.hasHiddenChats()).toBe(true);
  });

  test("scrub drops hidden list items, wrapped entries and links, keeps the rest", () => {
    const view = createAgentView(storage, "visible-parent");
    const scrubbed = scrubHiddenAgents(
      {
        agents: [{ id: "visible-parent" }, { id: "hidden-child" }],
        entries: [{ agent: { id: "hidden-child" } }, { agent: { id: "visible-of-hidden" } }],
        subscriptions: [{ targetAgentId: "hidden-stranger" }],
        archivedAgentIds: ["hidden-child", "visible-parent"],
        agent: {
          id: "visible-of-hidden",
          parentAgentId: "hidden-child",
          labels: {
            [PARENT_AGENT_ID_LABEL]: "hidden-child",
            [PARENT_SERVER_ID_LABEL]: "srv",
            keep: "yes",
          },
        },
      },
      view,
    );
    expect(scrubbed).toEqual({
      agents: [{ id: "visible-parent" }],
      entries: [{ agent: { id: "visible-of-hidden" } }],
      subscriptions: [],
      archivedAgentIds: ["visible-parent"],
      agent: { id: "visible-of-hidden", labels: { keep: "yes" } },
    });
  });
});

test("an owner relay loses its chat for every agent, even one shown to agents since", () => {
  const relayedBy = (agentId: string) => ({
    items: [{ agentMessage: { text: "Ship it", ownerRelay: { agentId } } }],
  });
  const view = createAgentView(storage, "visible-parent");
  for (const agentId of ["hidden-child", "visible-parent"]) {
    const scrubbed = scrubHiddenAgents(relayedBy(agentId), view);
    expect(scrubbed).toEqual({ items: [{ agentMessage: { text: "Ship it", ownerRelay: {} } }] });
    expect(scrubHiddenAgents(scrubbed, view)).toBe(scrubbed);
  }
});

describe("agent directory", () => {
  function directoryWith(view: AgentView) {
    return new AgentDirectory({
      storage,
      manager: { listAgents: () => [] },
      workspaces: { get: async () => null },
      projectLive: () => {
        throw new Error("No live agents in this suite");
      },
      projectStored: (stored, validProviders) => projectTestStoredAgent(stored, { validProviders }),
      isProviderVisible: () => true,
      registeredProviders: () => ["codex"],
      view,
    });
  }

  test("agents list no hidden chat and see no hidden parent", async () => {
    const agents = await directoryWith(createAgentView(storage, "visible-parent")).list({
      includeBackground: true,
    });
    expect(agents.map((agent) => agent.id).toSorted()).toEqual([
      "visible-of-hidden",
      "visible-parent",
    ]);
    const orphan = agents.find((agent) => agent.id === "visible-of-hidden");
    expect(orphan?.labels?.[PARENT_AGENT_ID_LABEL]).toBeUndefined();
  });

  test("a label filter cannot find a hidden parent's children through the cut link", async () => {
    const agents = await directoryWith(createAgentView(storage, "visible-parent")).list({
      includeBackground: true,
      labels: { [PARENT_AGENT_ID_LABEL]: "hidden-child" },
    });
    expect(agents).toEqual([]);
  });

  test("history leaves out the child of a hidden parent in every order", async () => {
    const directory = directoryWith(createAgentView(storage, "visible-parent"));
    for (const key of ["title", "status_priority", "updated_at"] as const) {
      const listed: string[] = [];
      for await (const batch of directory.scan({
        filter: { includeArchived: true, includeBackground: true, excludeSubagents: true },
        sort: [{ key, direction: "desc" }],
        cursor: null,
        firstBatchSize: 10,
      })) {
        listed.push(...batch.map((agent) => agent.id));
      }
      expect({ key, listed }).toEqual({ key, listed: ["visible-parent"] });
    }
  });

  test("the owner lists every chat", async () => {
    const agents = await directoryWith({ hides: () => false }).list({ includeBackground: true });
    expect(agents).toHaveLength(5);
  });
});

describe("delivery guard", () => {
  function guarded() {
    const delivered: string[] = [];
    const sources: unknown[] = [];
    const core = {
      enqueue: async (message: { recipientId: string; messageId?: string; source?: unknown }) => {
        delivered.push(message.recipientId);
        sources.push(message.source);
        return {
          status: "queued" as const,
          messageId: message.messageId ?? "m",
          activeTurnBehavior: "queue" as const,
          guidance: "Queued.",
          dispatched: Promise.resolve("steered" as const),
        };
      },
    } as unknown as AgentMessageDelivery;
    const delivery = guardHiddenChatDelivery(core, {
      serverId: "srv_local",
      isHidden: (id) => storage.isHiddenFromAgents(id),
    });
    const send = (
      from: string,
      to: string,
      kind: "agent-message" | "agent-notification",
      event?: "finished" | "closed",
    ) =>
      delivery.enqueue({
        recipientId: to,
        text: `${from} says hi`,
        source: { kind, agentId: from, ...(event ? { event } : {}) },
      } as Parameters<AgentMessageDelivery["enqueue"]>[0]);
    return { delivered, sources, send };
  }

  test("a hidden chat's message to a visible chat becomes an owner relay", async () => {
    const { delivered, sources, send } = guarded();
    await send("hidden-child", "visible-parent", "agent-message");
    expect(delivered).toEqual(["visible-parent"]);
    expect(sources).toEqual([{ kind: "owner-relay", agentId: "hidden-child" }]);
  });

  test("news about a hidden chat never reaches a visible subscriber", async () => {
    const { delivered, send } = guarded();
    await send("hidden-child", "visible-parent", "agent-notification");
    await send("hidden-child", "visible-parent", "agent-notification", "finished");
    expect(delivered).toEqual([]);
  });

  test("the closed notice that ends a subscription on hiding passes", async () => {
    const { delivered, send } = guarded();
    await send("hidden-child", "visible-parent", "agent-notification", "closed");
    expect(delivered).toEqual(["visible-parent"]);
  });

  test("hidden to hidden and visible to anyone pass", async () => {
    const { delivered, sources, send } = guarded();
    await send("hidden-child", "hidden-grandchild", "agent-message");
    await send("visible-parent", "hidden-child", "agent-message");
    expect(delivered).toEqual(["hidden-grandchild", "hidden-child"]);
    expect(sources).toEqual([
      { kind: "agent-message", agentId: "hidden-child" },
      { kind: "agent-message", agentId: "visible-parent" },
    ]);
  });
});

describe("agent-facing sockets", () => {
  test("only CLI and MCP clients are agent-facing, plugins are not", () => {
    expect(isAgentFacingClient({ clientType: "cli", lifecycle: "reconnectable" })).toBe(true);
    expect(isAgentFacingClient({ clientType: "mcp", lifecycle: "reconnectable" })).toBe(true);
    expect(isAgentFacingClient({ clientType: "cli", lifecycle: "ephemeral-plugin" })).toBe(false);
    expect(isAgentFacingClient({ clientType: "mobile", lifecycle: "reconnectable" })).toBe(false);
    expect(isAgentFacingClient({ clientType: "browser", lifecycle: "reconnectable" })).toBe(false);
  });

  test("a request naming a hidden chat is refused", () => {
    const view = createAgentView(storage);
    const request = (agentId: string) =>
      ({ type: "fetch_agent_request", requestId: "r", agentId }) as SessionInboundMessage;
    expect(hiddenAgentInRequest(request("hidden-child"), view)).toBe("hidden-child");
    expect(hiddenAgentInRequest(request("visible-parent"), view)).toBeNull();
  });

  test("news about a hidden chat is dropped, replies pass, lists are scrubbed", () => {
    const view = createAgentView(storage);
    const update = (id: string) =>
      ({ type: "agent_update", payload: { kind: "upsert", agent: { id } } }) as never;
    expect(isNewsAboutHiddenChat(update("hidden-child"), view)).toBe(true);
    expect(isNewsAboutHiddenChat(update("visible-parent"), view)).toBe(false);
    const stream = {
      type: "agent_stream",
      payload: { agentId: "hidden-child", event: {} },
    } as unknown as SessionOutboundMessage;
    expect(isNewsAboutHiddenChat(stream, view)).toBe(true);
    const created = {
      type: "agent.create.response",
      payload: { requestId: "r", agent: { id: "hidden-child" } },
    } as unknown as SessionOutboundMessage;
    expect(isNewsAboutHiddenChat(created, view)).toBe(false);
    const list = {
      type: "fetch_agents_response",
      payload: { requestId: "r", entries: [{ agent: { id: "hidden-child" } }] },
    } as unknown as SessionOutboundMessage;
    const scrubbed = scrubHiddenChats(list, view);
    expect(scrubbed).toMatchObject({ payload: { entries: [] } });
    // Delivery authorizes by object identity: a second pass must return the same object.
    expect(scrubHiddenChats(scrubbed, view)).toBe(scrubbed);
  });
});
