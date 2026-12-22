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
