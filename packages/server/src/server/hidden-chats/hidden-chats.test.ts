import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@getpaseo/protocol/agent-labels";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { buildStoredAgentPayload } from "../agent/agent-projections.js";
import { AgentStorage, type StoredAgentRecord } from "../agent/agent-storage.js";
import { AgentDirectory } from "../agent/directory.js";
import type { AgentMessageDelivery } from "../agent/agent-messages/delivery.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { createAgentView, scrubHiddenAgents, type AgentView } from "./agent-view.js";
import { guardHiddenChatDelivery, OWNER_DRAFT_GUIDANCE } from "./delivery-guard.js";
import { permissionAnswerDraft } from "./owner-drafts.js";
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
  home = await mkdtemp(join(tmpdir(), "hidden-chats-"));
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
  await rm(home, { recursive: true, force: true });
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

describe("agent directory", () => {
  function directoryWith(view: AgentView) {
    return new AgentDirectory({
      storage,
      manager: { listAgents: () => [] },
      workspaces: { get: async () => null },
      projectLive: () => {
        throw new Error("No live agents in this suite");
      },
      projectStored: (stored) =>
        buildStoredAgentPayload(stored, ["codex"], (_provider, own) => own ?? {}),
      isProviderVisible: () => true,
      isStoredProviderAvailable: () => true,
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

  test("the owner lists every chat", async () => {
    const agents = await directoryWith({ hides: () => false }).list({ includeBackground: true });
    expect(agents).toHaveLength(5);
  });
});

describe("delivery guard", () => {
  function guarded() {
    const delivered: string[] = [];
    const drafts: Array<{ recipientId: string; text: string }> = [];
    const core = {
      enqueue: async (message: { recipientId: string; messageId?: string }) => {
        delivered.push(message.recipientId);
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
      addOwnerDraft: async (recipientId, text) => drafts.push({ recipientId, text }),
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
    return { delivered, drafts, send };
  }

  test("a hidden chat's message to a visible chat becomes an owner draft", async () => {
    const { delivered, drafts, send } = guarded();
    const receipt = await send("hidden-child", "visible-parent", "agent-message");
    expect(delivered).toEqual([]);
    expect(drafts).toEqual([{ recipientId: "visible-parent", text: "hidden-child says hi" }]);
    expect(receipt.guidance).toBe(OWNER_DRAFT_GUIDANCE);
  });

  test("news about a hidden chat never reaches a visible subscriber", async () => {
    const { delivered, drafts, send } = guarded();
    await send("hidden-child", "visible-parent", "agent-notification");
    await send("hidden-child", "visible-parent", "agent-notification", "finished");
    expect(delivered).toEqual([]);
    expect(drafts).toEqual([]);
  });

  test("the closed notice that ends a subscription on hiding passes", async () => {
    const { delivered, send } = guarded();
    await send("hidden-child", "visible-parent", "agent-notification", "closed");
    expect(delivered).toEqual(["visible-parent"]);
  });

  test("hidden to hidden and visible to anyone pass", async () => {
    const { delivered, send } = guarded();
    await send("hidden-child", "hidden-grandchild", "agent-message");
    await send("visible-parent", "hidden-child", "agent-message");
    expect(delivered).toEqual(["hidden-grandchild", "hidden-child"]);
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

test("a permission answer reads as plain words in the owner's message box", () => {
  expect(permissionAnswerDraft({ answers: { Database: ["Postgres", "SQLite"] } })).toBe(
    "Database: Postgres, SQLite",
  );
  expect(permissionAnswerDraft({ response: { behavior: "deny", message: "no" } })).toBe("Deny: no");
});
