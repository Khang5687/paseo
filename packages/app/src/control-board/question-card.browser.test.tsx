import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { useAnswerFor } from "@/needs-you/send-every-chat";
import { saveQuestionAnswer, useQuestionAnswerStore } from "@/questions/answer-store";
import { BoardQuestionCard } from "./question-card";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SERVER_ID = "srv-card";
const AGENT_ID = "agent-card";
const QUESTION: AgentOpenQuestion = {
  id: "Q1",
  label: "Q1",
  title: "Button color",
  body: "",
  pick: "Blue",
  askedAt: "2026-12-20T00:00:00Z",
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function Card() {
  const answerFor = useAnswerFor();
  return (
    <BoardQuestionCard
      serverId={SERVER_ID}
      agentId={AGENT_ID}
      question={QUESTION}
      answer={answerFor(SERVER_ID, AGENT_ID, QUESTION)}
    />
  );
}

function mountCard() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(<Card />));
}

/** What All picks does, and what a pick taken on another device amounts to. */
function takePickFromOutside() {
  act(() =>
    saveQuestionAnswer({
      serverId: SERVER_ID,
      agentId: AGENT_ID,
      questionId: QUESTION.id,
      answer: { pick: true, text: "", files: [] },
    }),
  );
}

function find(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  useQuestionAnswerStore.setState({ answers: {} });
});

describe("BoardQuestionCard", () => {
  it("folds when its pick is taken from outside the card, and Change opens it again", () => {
    mountCard();
    expect(find("board-question-Q1-answered")).toBeNull();

    takePickFromOutside();
    expect(find("board-question-Q1-answered")).not.toBeNull();

    act(() => find("board-question-Q1-change")?.click());
    expect(find("board-question-Q1-answered")).toBeNull();
    expect(find("board-question-Q1-text")).not.toBeNull();
  });

  it("stays open while the cursor is in its answer box", () => {
    mountCard();
    act(() => find("board-question-Q1-text")?.focus());

    takePickFromOutside();
    expect(find("board-question-Q1-text")).not.toBeNull();
    expect(document.activeElement).toBe(find("board-question-Q1-text"));
  });
});
