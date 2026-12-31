import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { describeQuestionBar } from "./question-bar";

const t = ((key: string, values?: { count?: number }) =>
  values?.count === undefined ? key : `${key}:${values.count}`) as unknown as TFunction;

function question(id: string, title: string): AgentOpenQuestion {
  return { id, label: id, title, body: "", pick: "A", askedAt: "2026-01-01" };
}

const focus: NeedsYouChat = {
  key: "omen:alpha",
  serverId: "omen",
  workspaceId: "alpha",
  projectId: "repo",
  projectName: "Repo",
  title: "Alpha",
  waitingSince: 1,
  questionGroups: [
    { agentId: "a1", questions: [question("Q1", "Color"), question("Q2", "Password rule")] },
  ],
  permissions: [],
  waitingCommands: [],
};

function answered(...ids: string[]): AnswerFor {
  return (_serverId, _agentId, { id }) =>
    ids.includes(id) ? { pick: true, text: "", files: [], updatedAt: 1 } : undefined;
}

function bar(answerFor: AnswerFor, notSent = false) {
  return describeQuestionBar({ focus, held: "held line", notSent, answerFor, t });
}

describe("the phone's question bar", () => {
  test("names the first question still open", () => {
    expect(bar(answered("Q1"))).toEqual({
      waiting: true,
      barTitle: "Password rule",
      barText: "board.questions:2  ·  board.pullUpAnswer",
    });
  });

  test("says SEND is what is left once every question has its answer", () => {
    expect(bar(answered("Q1", "Q2"))).toEqual({
      waiting: true,
      barTitle: "board.answeredTapSend",
      barText: "board.questions:2  ·  board.pullUpSend",
    });
  });

  test("says when SEND did not get there", () => {
    expect(bar(answered("Q1", "Q2"), true).barTitle).toBe("board.notSent");
  });

  test("a chat that waits on nothing shows where it stands", () => {
    expect(
      describeQuestionBar({
        focus: null,
        held: "held line",
        notSent: false,
        answerFor: answered(),
        t,
      }),
    ).toEqual({ waiting: false, barTitle: "held line", barText: "board.pullUpNext" });
  });
});
