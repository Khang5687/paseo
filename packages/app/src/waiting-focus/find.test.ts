import { afterEach, describe, expect, test } from "vitest";
import type { AgentOpenQuestion, AgentOwnerTodo } from "@getpaseo/protocol/messages";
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
    workspaceAgentActivity: new Map([["w", { status: "needs_input", enteredAt: null }]]),
    pendingPermissions: new Map(),
    serverInfo: { features: { ownerTodoCommands: true } },
    workspaces: new Map([["w", { id: "w", status: "needs_input", name: "w" }]]),
  } as unknown as SessionState;
  useSessionStore.setState({ sessions: { omen } });
}

afterEach(() => useSessionStore.setState({ sessions: {} }));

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
    expect(findWaitingBoxes(TARGET).map((box) => box.agentId)).toEqual(["older", "newer"]);
  });
});
