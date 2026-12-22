import { describe, expect, test } from "vitest";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { questionKey, type NeedsYouChat } from "@/needs-you/model";
import { findClosedQuestion, isAskedAgain, keepClosedQuestions } from "./closed-question";

function question(id: string, askedAt = "2026-01-01"): AgentOpenQuestion {
  return {
    id,
    label: id,
    title: `${id} title`,
    body: "",
    pick: "A",
    askedAt,
    answer: { pick: false, text: `${id} saved`, files: [], updatedAt: 1 },
  };
}

function chat(workspaceId: string, groups: Record<string, AgentOpenQuestion[]>): NeedsYouChat {
  return {
    key: `omen:${workspaceId}`,
    serverId: "omen",
    workspaceId,
    projectId: "repo",
    projectName: "Repo",
    title: workspaceId,
    waitingSince: 1,
    questionGroups: Object.entries(groups).map(([agentId, questions]) => ({ agentId, questions })),
    permissions: [],
    waitingCommands: [],
  };
}

const alpha = chat("alpha", { a1: [question("Q1"), question("Q2"), question("Q3")] });
const beta = chat("beta", { b1: [question("Q4")] });
const gamma = chat("gamma", { g1: [question("Q5")], g2: [question("Q6")] });
const shown = [alpha, beta, gamma];

function typedIn(agentId: string, id: string, words = "half a tho") {
  return { key: questionKey("omen", agentId, id), words };
}

function ids(chats: readonly NeedsYouChat[]): string[] {
  return chats.flatMap((entry) =>
    entry.questionGroups.flatMap((group) => group.questions.map((q) => `${entry.title}/${q.id}`)),
  );
}

function close(chats: NeedsYouChat[], agentId: string, id: string) {
  const closed = findClosedQuestion({ chats, shown, typedIn: typedIn(agentId, id) });
  if (!closed) throw new Error("Expected the question to be found");
  return closed;
}

describe("a question that closes while the owner types in it", () => {
  test("a question that is still open is not closed", () => {
    expect(findClosedQuestion({ chats: shown, shown, typedIn: typedIn("a1", "Q2") })).toBeNull();
  });

  test("its card keeps its place among the questions left, without a pick or an answer", () => {
    const live = [chat("alpha", { a1: [question("Q1"), question("Q3")] }), beta, gamma];
    const closed = close(live, "a1", "Q2");
    expect(closed.words).toBe("half a tho");
    const kept = keepClosedQuestions(live, [closed]);
    expect(ids(kept)).toEqual(ids(shown));
    expect(kept[0].questionGroups[0].questions[1]).toMatchObject({ pick: null, answer: undefined });
  });

  test("the question before it closed too: it stays before the ones that came after", () => {
    const live = [chat("alpha", { a1: [question("Q3")] }), beta, gamma];
    expect(ids(keepClosedQuestions(live, [close(live, "a1", "Q2")]))).toEqual([
      "alpha/Q2",
      "alpha/Q3",
      "beta/Q4",
      "gamma/Q5",
      "gamma/Q6",
    ]);
  });

  test("the last question of its agent, or of its chat, brings that back at its place", () => {
    const withoutAgent = [alpha, beta, chat("gamma", { g2: [question("Q6")] })];
    expect(ids(keepClosedQuestions(withoutAgent, [close(withoutAgent, "g1", "Q5")]))).toEqual(
      ids(shown),
    );
    const withoutChat = [alpha, gamma];
    expect(ids(keepClosedQuestions(withoutChat, [close(withoutChat, "b1", "Q4")]))).toEqual(
      ids(shown),
    );
  });

  test("asked again: the live question wins", () => {
    const live = [alpha, gamma];
    const closed = close(live, "b1", "Q4");
    expect(isAskedAgain(live, closed)).toBe(false);
    expect(isAskedAgain(shown, closed)).toBe(true);
    expect(ids(keepClosedQuestions([...shown], [closed]))).toEqual(ids(shown));
  });
});
