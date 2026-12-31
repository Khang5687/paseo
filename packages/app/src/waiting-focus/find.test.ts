import { afterEach, describe, expect, test } from "vitest";
import type { AgentOpenQuestion, AgentOwnerTodo } from "@getpaseo/protocol/messages";
import { useOutboxStore } from "@/composer/outbox/store";
import { useSessionStore, type Agent, type SessionState } from "@/stores/session-store";
import { buildThreadAgentIndex } from "@/subagents/policies";
import { asksOffScreen, findWaitingChat, findWaitingStops, goOnByTouch } from "./find";
import { rememberStop } from "./stops";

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
    agentDetails: new Map(),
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
  rememberStop(null);
});

/** "build" for a chat without a box, "build: questions" for one with. */
const listStops = () =>
  findWaitingStops(TARGET).map((stop) =>
    stop.box ? `${stop.agentId}: ${stop.box.kind}` : stop.agentId,
  );

function answer(agentId: string): void {
  const sent = { id: "m", serverId: "omen", agentId, questionIds: ["q"], failure: null };
  useOutboxStore.setState({ entries: { m: sent }, waiting: { m: true } } as never);
}

describe("a waiting workspace", () => {
  test("opens at the chat whose command waits, which has no box", () => {
    showChats({ shown: {}, build: { ownerTodos: [command] } });
    expect(findWaitingChat(TARGET).target).toEqual({ kind: "agent", agentId: "build" });
    expect(listStops()).toEqual(["build"]);
  });

  test("a chat with a command comes after those with a box, and once when it has both", () => {
    showChats({
      runs: { ownerTodos: [command] },
      both: { openQuestions: [question("2026-01-01T12:00:00.000Z")], ownerTodos: [command] },
      asks: { openQuestions: [question("2026-01-01T11:00:00.000Z")] },
    });
    expect(listStops()).toEqual(["both: questions", "asks: questions", "runs"]);
  });

  test("opens at the question that waits longest, and its box comes before the others", () => {
    showChats({
      newer: { openQuestions: [question("2026-01-01T12:00:00.000Z")] },
      older: { openQuestions: [question("2026-01-01T11:00:00.000Z")] },
    });
    expect(findWaitingChat(TARGET).target).toEqual({ kind: "agent", agentId: "older" });
    expect(listStops()).toEqual(["older: questions", "newer: questions"]);
  });

  test("goes on to the other question while the first one's answer is on its way", () => {
    showChats({
      newer: { openQuestions: [question("2026-01-01T12:00:00.000Z")] },
      older: { openQuestions: [question("2026-01-01T11:00:00.000Z")] },
    });
    answer("older");
    expect(findWaitingChat(TARGET).target).toEqual({ kind: "agent", agentId: "newer" });
    expect(listStops()).toEqual(["newer: questions"]);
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
      return listStops();
    };
    const kept = ["a: permission", "b: permission", "c: questions"];
    expect(order("2026-01-02T10:00:00.000Z", "2026-01-02T11:00:00.000Z")).toEqual(kept);
    expect(order("2026-01-02T12:00:00.000Z", "2026-01-02T11:00:00.000Z")).toEqual(kept);
  });
});

describe("Next for you, by touch", () => {
  const OTHER = { serverId: "omen", workspaceId: "elsewhere" };

  /** Taps from the chat on screen, so many times; the chats it opens, or the other workspace. */
  function tap(shown: string, times: number, waiting = [TARGET, OTHER]): (string | null)[] {
    let onScreen = shown;
    return Array.from({ length: times }, () => {
      const next = goOnByTouch({ waiting, open: TARGET, shownAgentIds: [onScreen] });
      if (next?.target?.kind !== "agent") return next && next.workspaceId;
      onScreen = next.target.agentId;
      return onScreen;
    });
  }

  test("goes to the other chats of the open workspace, then to the next workspace", () => {
    showChats({
      shown: {},
      asks: { openQuestions: [question("2026-01-01T11:00:00.000Z")] },
      runs: { ownerTodos: [command] },
    });
    expect(tap("shown", 3)).toEqual(["asks", "runs", "elsewhere"]);
  });

  test("goes to the next workspace when only the chat on screen asks", () => {
    showChats({ runs: { ownerTodos: [command] } });
    expect(tap("runs", 1)).toEqual(["elsewhere"]);
    expect(tap("runs", 1, [TARGET])).toEqual([null]);
  });

  test("shows only while a tap has a chat to go to", () => {
    showChats({
      shown: {},
      asks: { openQuestions: [question("2026-01-01T11:00:00.000Z")] },
    });
    expect(asksOffScreen(TARGET, ["shown"])).toBe(true);
    expect(asksOffScreen(TARGET, ["asks"])).toBe(false);
    // The host is away, so its row still says that the chat asks.
    answer("asks");
    expect(asksOffScreen(TARGET, ["shown"])).toBe(false);
    expect(tap("shown", 1, [TARGET])).toEqual([null]);

    showChats({
      shown: {},
      sub: { parentAgentId: "shown", createdAt: new Date(0), pendingPermissions: [box] },
    });
    expect(asksOffScreen(TARGET, ["shown"])).toBe(true);
    expect(tap("shown", 1, [TARGET])).toEqual(["sub"]);
  });

  test("goes round in the open workspace when no other one waits", () => {
    showChats({ first: { ownerTodos: [command] }, second: { ownerTodos: [command] } });
    expect(tap("first", 3, [TARGET])).toEqual(["second", "first", "second"]);
  });
});
