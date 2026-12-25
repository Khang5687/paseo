import type { QueryClient } from "@tanstack/react-query";
import { assert as assertProperty, asyncProperty, constantFrom, integer, record } from "fast-check";
import { afterEach, expect, it } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { type Agent, useSessionStore } from "@/stores/session-store";
import { TURN_LIVENESS_IDLE } from "@/timeline/turn-liveness";
import { renameAgent } from "./rename-chat";

const HOST = "srv";
const ROW = "ws";

afterEach(() => {
  useSessionStore.getState().clearSession(HOST);
});

function chat(id: string, options: { parent?: string; archived?: boolean } = {}): Agent {
  return {
    id,
    serverId: HOST,
    title: "Old name",
    workspaceId: ROW,
    labels: {},
    parentAgentId: options.parent ?? null,
    archivedAt: options.archived ? new Date(0) : null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastActivityAt: new Date(0),
    status: "idle",
    turn: TURN_LIVENESS_IDLE,
    pendingPermissions: [],
    requiresAttention: false,
  } as unknown as Agent;
}

/** Renames the chat `main` in a row that holds `agents`, and returns both names after it. */
async function renameMain(
  agents: readonly Agent[],
  name: string,
  { hostKeepsOwnNames = true, rowNamedByHim = false } = {},
) {
  const store = useSessionStore.getState();
  store.initializeSession(HOST, null as unknown as DaemonClient);
  store.updateSessionServerInfo(HOST, {
    serverId: HOST,
    hostname: HOST,
    version: "0.23.0",
    features: { workspaceTitleFollowsChat: hostKeepsOwnNames },
  });
  store.setAgents(HOST, new Map(agents.map((agent) => [agent.id, agent])));
  const names = { chat: "Old name", row: "Old name" };
  const client = {
    updateAgent: async (_id: string, update: { name: string }) => {
      names.chat = update.name;
    },
    setWorkspaceTitle: async (
      _id: string,
      title: string,
      _requestId?: string,
      options?: { followsChat?: boolean },
    ) => {
      if (!(options?.followsChat && rowNamedByHim)) names.row = title;
    },
  } as unknown as DaemonClient;
  const queryClient = { invalidateQueries: async () => undefined } as unknown as QueryClient;
  await renameAgent({ client, queryClient, serverId: HOST, agentId: "main", name });
  store.clearSession(HOST);
  return names;
}

const chatRows = record({
  others: integer({ min: 0, max: 2 }),
  subagents: integer({ min: 0, max: 3 }),
  archived: integer({ min: 0, max: 2 }),
  name: constantFrom("Pay invoices", "Fix login", "Trip"),
});

it("rule: Rename on a row that holds one chat changes the name on that row", async () => {
  await assertProperty(
    asyncProperty(chatRows, async ({ others, subagents, archived, name }) => {
      const names = await renameMain(
        [
          ...Array.from({ length: archived }, (_, n) => chat(`old-${n}`, { archived: true })),
          chat("main"),
          ...Array.from({ length: others }, (_, n) => chat(`other-${n}`)),
          ...Array.from({ length: subagents }, (_, n) => chat(`sub-${n}`, { parent: "main" })),
        ],
        name,
      );
      // With a second chat in the row its name stands for both, so it stays.
      expect(names).toEqual({ chat: name, row: others === 0 ? name : "Old name" });
    }),
  );
});

it("puts the new name on a row with one chat and its subagent", async () => {
  expect(await renameMain([chat("main"), chat("sub", { parent: "main" })], " Trip ")).toEqual({
    chat: "Trip",
    row: "Trip",
  });
});

it("leaves a row he named himself alone, also on a host that cannot tell", async () => {
  const kept = { chat: "Trip", row: "Old name" };
  expect(await renameMain([chat("main")], "Trip", { rowNamedByHim: true })).toEqual(kept);
  expect(await renameMain([chat("main")], "Trip", { hostKeepsOwnNames: false })).toEqual(kept);
});
