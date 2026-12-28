import { afterEach, describe, expect, test } from "vitest";
import type { AgentOpenQuestion, AgentOwnerTodo } from "@getpaseo/protocol/messages";
import { useOutboxStore } from "@/composer/outbox/store";
import { useSessionStore, type Agent, type SessionState } from "@/stores/session-store";
import { buildThreadAgentIndex } from "@/subagents/policies";
import { findWaitingBoxes, findWaitingChat } from "./find";

const TARGET = { serverId: "omen", workspaceId: "w" };

function question(askedAt: string): AgentOpenQuestion {
  return { id: "q", label: "Q1", title: "Ready?", body: "", pick: "yes", askedAt };
}

const command: AgentOwnerTodo = {
  id: "t",
  text: "run C1",
  listedAt: "2026-01-01T10:00:00.000Z",
  commands: [{ label: "C1", code: "ls", info: "bash" }],
};

const box = {
  id: "p",
  provider: "claude",
  name: "Bash",
  kind: "tool",
} as Agent["pendingPermissions"][number];

function showChats(chats: Record<string, Partial<Agent>>): void {
  const agents = new Map(
    Object.entries(chats).map(([id, chat]) => [
      id,
      {
        id,
        workspaceId: "w",
        status: "idle",
        turn: { phase: "idle", cancellationRequestId: null },
        pendingPermissions: [],
        updatedAt: new Date("2026-01-02"),
        labels: {},
        ...chat,
      } as unknown as Agent,
    ]),
  );
  const omen = {
    agents,
    threadAgents: buildThreadAgentIndex(agents),
    workspaceAgentActivity: new Map(),
    pendingPermissions: new Map(
      [...agents.values()].flatMap(({ id: agentId, pendingPermissions }) =>
        pendingPermissions.map((request) => [agentId, { key: agentId, agentId, request }] as const),
      ),
    ),
    serverInfo: { features: { ownerTodoCommands: true } },
    workspaces: new Map([
      ["w", { id: "w", name: "w", status: "needs_input", statusEnteredAt: null }],
    ]),
  } as unknown as SessionState;
  useSessionStore.setState({ sessions: { omen } });
}

const NO_ANSWERS = { entries: {}, waiting: {} };

afterEach(() => {
  useSessionStore.setState({ sessions: {} });
  useOutboxStore.setState(NO_ANSWERS);
});

describe("a waiting workspace", () => {
  test("opens at the chat whose command waits, which has no box", () => {
    showChats({ shown: {}, build: { ownerTodos: [command] } });
    expect(findWaitingChat(TARGET).target).toEqual({ kind: "agent", agentId: "build" });
    expect(findWaitingBoxes(TARGET)).toEqual([]);
  });

  test("opens at the question that waits longest, and its box comes before the others", () => {
    showChats({
      newer: { openQuestions: [question("2026-01-01T12:00:00.000Z")] },
      older: { openQuestions: [question("2026-01-01T11:00:00.000Z")] },
    });
    expect(findWaitingChat(TARGET).target).toEqual({ kind: "agent", agentId: "older" });
    expect(findWaitingBoxes(TARGET).map(({ agentId }) => agentId)).toEqual(["older", "newer"]);
  });

  function answer(agentId: string): void {
    const sent = { id: "m", serverId: "omen", agentId, questionIds: ["q"], failure: null };
    useOutboxStore.setState({ entries: { m: sent }, waiting: { m: true } } as never);
  }

  test("goes on to the other question while the first one's answer is on its way", () => {
    showChats({
      newer: { openQuestions: [question("2026-01-01T12:00:00.000Z")] },
      older: { openQuestions: [question("2026-01-01T11:00:00.000Z")] },
    });
    answer("older");
    expect(findWaitingChat(TARGET).target).toEqual({ kind: "agent", agentId: "newer" });
    expect(findWaitingBoxes(TARGET).map(({ agentId }) => agentId)).toEqual(["newer"]);
  });

  test("goes on to a command, which has no card, once the only question is answered", () => {
    showChats({
      asks: { openQuestions: [question("2026-01-01T11:00:00.000Z")] },
      build: { ownerTodos: [command] },
    });
    answer("asks");
    expect(findWaitingChat(TARGET).target).toEqual({ kind: "agent", agentId: "build" });
  });

  test("goes on to a subagent's permission box once the only question is answered", () => {
    showChats({
      asks: { openQuestions: [question("2026-01-01T11:00:00.000Z")] },
      sub: { parentAgentId: "asks", createdAt: new Date(0), pendingPermissions: [box] },
    });
    answer("asks");
    expect(findWaitingChat(TARGET).target).toEqual({ kind: "agent", agentId: "sub" });
  });

  test("stays at the answered chat when the command that still waits is its own", () => {
    showChats({
      quiet: {},
      asks: { openQuestions: [question("2026-01-01T11:00:00.000Z")], ownerTodos: [command] },
    });
    answer("asks");
    expect(findWaitingChat(TARGET).target).toEqual({ kind: "agent", agentId: "asks" });
  });

  test("keeps the order of its permission boxes while their agents work on", () => {
    const order = (first: string, second: string) => {
      showChats({
        a: { pendingPermissions: [box], updatedAt: new Date(first) },
        b: { pendingPermissions: [box], updatedAt: new Date(second) },
        c: { openQuestions: [question("2026-01-01T11:00:00.000Z")] },
      });
      return findWaitingBoxes(TARGET).map(({ agentId }) => agentId);
    };
    expect(order("2026-01-02T10:00:00.000Z", "2026-01-02T11:00:00.000Z")).toEqual(["a", "b", "c"]);
    expect(order("2026-01-02T12:00:00.000Z", "2026-01-02T11:00:00.000Z")).toEqual(["a", "b", "c"]);
  });
});
