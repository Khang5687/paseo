import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  record,
} from "fast-check";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import type { AnswerFor, NeedsYouChat } from "./model";
import { sendEveryChat } from "./send-every-chat";

const { getClient } = vi.hoisted(() => ({ getClient: vi.fn() }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient,
    getSnapshot: () => null,
    subscribe: () => () => {},
    reconnectNow: () => {},
    holdSocketsOpen: () => () => {},
  }),
}));

/** A host that takes the message, or refuses it with a reason. */
function connectedClient(refusal: string | null) {
  const sendAgentMessage = async () => {
    if (refusal !== null) throw new Error(refusal);
  };
  return { isConnected: true, getLastServerInfoMessage: () => null, sendAgentMessage };
}

const QUESTION: AgentOpenQuestion = {
  id: "Q1",
  label: "Q1",
  title: "Which one?",
  body: "",
  pick: "A",
  askedAt: "2026-01-01",
};

function chat(workspaceId: string): NeedsYouChat {
  return {
    key: `omen:${workspaceId}`,
    serverId: "omen",
    workspaceId,
    projectId: "repo",
    projectName: "Repo",
    title: workspaceId,
    waitingSince: 1,
    questionGroups: [{ agentId: `${workspaceId}-main`, questions: [QUESTION] }],
    permissions: [],
    waitingCommands: [],
  };
}

const answerAlpha: AnswerFor = (_serverId, agentId) =>
  agentId === "alpha-main" ? { pick: true, text: "", files: [], updatedAt: 1 } : undefined;

async function send() {
  const failed: [string, string | null][] = [];
  const result = await sendEveryChat({
    chats: [chat("alpha"), chat("beta")],
    answerFor: answerAlpha,
    activeTurnBehavior: "steer",
    onFailed: ({ title }, reason) => failed.push([title, reason]),
  });
  return { failed, count: result.sentChats };
}

const sends = array(
  record({
    isAnswered: boolean(),
    host: constantFrom("takes it", "is away", "refuses"),
    reason: constantFrom("The disk is full", "Agent not found", "?"),
  }),
  { maxLength: 6 },
);

test("rule: SEND names every chat that refused its answer, and a host the others wait for", async () => {
  // Answers for a host that stays away are still on their way in the next run: new hosts each time.
  let runs = 0;
  await assertProperty(
    asyncProperty(sends, async (boards) => {
      runs += 1;
      const hostId = (index: number) => `run${runs}-host-${index}`;
      const chats = boards.map((_, index) =>
        Object.assign(chat(`chat${index}`), { serverId: hostId(index) }),
      );
      const at = (serverId: string) => boards[Number(serverId.split("-").at(-1))]!;
      getClient.mockImplementation((serverId: string) => {
        const { host, reason } = at(serverId);
        if (host === "is away") return null;
        return connectedClient(host === "refuses" ? reason : null);
      });
      const failed = new Map<string, string | null>();
      const { sentChats, waitsForHost } = await sendEveryChat({
        chats,
        answerFor: (serverId) =>
          at(serverId).isAnswered ? { pick: true, text: "", files: [], updatedAt: 1 } : undefined,
        activeTurnBehavior: "steer",
        onFailed: ({ serverId }, reason) => failed.set(serverId, reason),
      });

      const expected = boards.flatMap(({ isAnswered, host, reason }, index) =>
        isAnswered && host === "refuses" ? [[hostId(index), reason] as const] : [],
      );
      expect([...failed].toSorted()).toEqual(expected);
      const answered = boards.filter(({ isAnswered }) => isAnswered).length;
      expect(sentChats).toBe(answered - expected.length);
      const away = boards.flatMap(({ isAnswered, host }, index) =>
        isAnswered && host === "is away" ? [hostId(index)] : [],
      );
      if (away.length === 0) expect(waitsForHost).toBeNull();
      else expect(away).toContain(waitsForHost);
    }),
  );
});

describe("a SEND that does not reach a chat", () => {
  afterEach(() => getClient.mockReset());

  test("a host that refuses the message gives its reason", async () => {
    getClient.mockReturnValue(connectedClient("The disk is full"));
    expect(await send()).toEqual({ failed: [["alpha", "The disk is full"]], count: 0 });
  });
});
