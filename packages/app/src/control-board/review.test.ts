import { afterEach, describe, expect, it } from "vitest";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { resolveAnswer } from "@/questions/answer-message";
import {
  questionAnswerScopeKey,
  saveQuestionAnswer,
  useQuestionAnswerStore,
} from "@/questions/answer-store";
import type { BoardReply } from "./reply-store";
import { listReviewGroups, takeOutAnswer } from "./review";

const serverId = "review-host";

function question(id: string, hostAnswer?: AgentOpenQuestion["answer"]): AgentOpenQuestion {
  return {
    id,
    label: id,
    title: `Title ${id}`,
    body: "",
    pick: `pick ${id}`,
    askedAt: "2026-01-01",
    ...(hostAnswer ? { answer: hostAnswer } : {}),
  };
}

function chat(workspaceId: string, agentId: string, questions: AgentOpenQuestion[]): NeedsYouChat {
  return {
    key: `${serverId}:${workspaceId}`,
    serverId,
    workspaceId,
    projectId: "repo",
    projectName: "Repo",
    title: `Chat ${workspaceId}`,
    waitingSince: 0,
    questionGroups: [{ agentId, questions }],
    permissions: [],
    waitingCommands: [],
  };
}

// The same answer the board shows: this device's newer copy, else the host's.
const answerFor: AnswerFor = (server, agentId, entry) =>
  resolveAnswer(
    useQuestionAnswerStore.getState().answers[questionAnswerScopeKey(server, agentId)]?.[entry.id],
    entry.answer,
  );

function reply(workspaceId: string, text: string): BoardReply {
  return {
    key: `${serverId}:${workspaceId}:agent-${workspaceId}`,
    serverId,
    workspaceId,
    agentId: `agent-${workspaceId}`,
    projectName: "Site",
    title: `Done ${workspaceId}`,
    text,
  };
}

afterEach(() => {
  useQuestionAnswerStore.setState({ answers: {} });
});

describe("the review behind SEND's count", () => {
  it("lists every answer by chat in queue order, then reply-only chats; empty chats stay out", () => {
    const chats = [
      chat("alpha", "a1", [question("Q1"), question("Q2")]),
      chat("beta", "b1", [question("Q3")]),
      chat("gamma", "g1", [question("Q4")]),
    ];
    saveQuestionAnswer({
      serverId,
      agentId: "a1",
      questionId: "Q2",
      answer: { pick: false, text: "grid", files: [] },
    });
    saveQuestionAnswer({
      serverId,
      agentId: "g1",
      questionId: "Q4",
      answer: { pick: true, text: "", files: [] },
    });
    const groups = listReviewGroups(chats, answerFor, [reply("done", "Ship it")]);
    const ids = (group: (typeof groups)[number]) => group.answers.map((a) => a.question.id);
    expect(groups.map((group) => [group.key, ids(group)])).toEqual([
      [`${serverId}:alpha`, ["Q2"]],
      [`${serverId}:gamma`, ["Q4"]],
      [`${serverId}:done`, []],
    ]);
    expect(groups[2]?.replies.map(({ text }) => text)).toEqual(["Ship it"]);
  });

  it("taking an answer out opens the card again, even over the host's older copy", () => {
    const hostAnswer = { pick: true, text: "", updatedAt: 1 };
    const chats = [chat("alpha", "a1", [question("Q1", hostAnswer), question("Q2")])];
    saveQuestionAnswer({
      serverId,
      agentId: "a1",
      questionId: "Q2",
      answer: { pick: false, text: "mine", files: [] },
    });
    expect(listReviewGroups(chats, answerFor, [])[0]?.answers).toHaveLength(2);

    takeOutAnswer({ serverId, agentId: "a1", questionId: "Q1" });
    expect(listReviewGroups(chats, answerFor, [])[0]?.answers.map((a) => a.question.id)).toEqual([
      "Q2",
    ]);

    takeOutAnswer({ serverId, agentId: "a1", questionId: "Q2" });
    expect(listReviewGroups(chats, answerFor, [])).toEqual([]);
  });
});
