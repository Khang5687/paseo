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
vi.mock("@/runtime/host-runtime", () => ({ getHostRuntimeStore: () => ({ getClient }) }));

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

test("rule: SEND names every chat its answer did not reach, and no other", async () => {
  await assertProperty(
    asyncProperty(sends, async (boards) => {
      const chats = boards.map((_, index) =>
        Object.assign(chat(`chat${index}`), { serverId: `host${index}` }),
      );
      const at = (serverId: string) => boards[Number(serverId.slice("host".length))]!;
      getClient.mockImplementation((serverId: string) => {
        const { host, reason } = at(serverId);
        if (host === "is away") return null;
        return {
          sendAgentMessage: async () => {
            if (host === "refuses") throw new Error(reason);
          },
        };
      });
      const failed = new Map<string, string | null>();
      const { sentChats } = await sendEveryChat({
        chats,
        answerFor: (serverId) =>
          at(serverId).isAnswered ? { pick: true, text: "", files: [], updatedAt: 1 } : undefined,
        activeTurnBehavior: "steer",
        onFailed: ({ serverId }, reason) => failed.set(serverId, reason),
      });

      const expected = boards.flatMap(({ isAnswered, host, reason }, index) =>
        isAnswered && host !== "takes it"
          ? [[`host${index}`, host === "refuses" ? reason : null] as const]
          : [],
      );
      expect([...failed].toSorted()).toEqual(expected);
      const answered = boards.filter(({ isAnswered }) => isAnswered).length;
      expect(sentChats).toBe(answered - expected.length);
    }),
  );
});

describe("a SEND that does not reach a chat", () => {
  afterEach(() => getClient.mockReset());

  test("a host that is away fails the chat with an answer, not the one without", async () => {
    getClient.mockReturnValue(null);
    expect(await send()).toEqual({ failed: [["alpha", null]], count: 0 });
  });

  test("a host that refuses the message gives its reason", async () => {
    getClient.mockReturnValue({
      sendAgentMessage: () => Promise.reject(new Error("The disk is full")),
    });
    expect(await send()).toEqual({ failed: [["alpha", "The disk is full"]], count: 0 });
  });
});
