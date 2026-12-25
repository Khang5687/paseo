import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  assert as assertProperty,
  constantFrom,
  oneof,
  option,
  property,
  string,
} from "fast-check";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { useAnswerFor } from "@/needs-you/send-every-chat";
import { buildAnswerMessage } from "@/questions/answer-message";
import {
  questionAnswerScopeKey,
  saveQuestionAnswer,
  useQuestionAnswerStore,
} from "@/questions/answer-store";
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

/** Words he typed on Needs you, the chat or another device and left without Enter. */
function leaveHalfTyped(text: string) {
  act(() =>
    saveQuestionAnswer({
      serverId: SERVER_ID,
      agentId: AGENT_ID,
      questionId: QUESTION.id,
      answer: { pick: false, text, files: [], draft: true },
    }),
  );
}

function find(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

function finish(how: "Set" | "Enter") {
  const box = find("board-question-Q1-text");
  act(() => {
    if (how === "Set") find("board-question-Q1-set")?.click();
    else box?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

/** What SEND writes for the card, null when it skips it. */
function sent() {
  const answers =
    useQuestionAnswerStore.getState().answers[questionAnswerScopeKey(SERVER_ID, AGENT_ID)];
  return buildAnswerMessage([QUESTION], ({ id }) => answers?.[id])?.text ?? null;
}

function unmountCard() {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  useQuestionAnswerStore.setState({ answers: {} });
}

afterEach(unmountCard);

it("rule: Set and Enter finish the words he sees in the box, also ones left half-typed elsewhere", () => {
  const typedWords = oneof(
    constantFrom("dark blue", "Đổi màu nhé", "🙂", "why?", " ", "x".repeat(300)),
    string(),
  );
  // Words that arrive while the cursor is in the box wait outside it: he sees the earlier ones.
  const arrivesWhileInBox = option(typedWords);
  assertProperty(
    property(
      typedWords,
      constantFrom("Set", "Enter"),
      constantFrom("before the card opens", "while the card is open"),
      arrivesWhileInBox,
      (words, how, when, later) => {
        unmountCard();
        if (when === "before the card opens") leaveHalfTyped(words);
        mountCard();
        if (when === "while the card is open") leaveHalfTyped(words);
        expect(sent()).toBeNull();
        if (later !== null) {
          act(() => find("board-question-Q1-text")?.focus());
          leaveHalfTyped(later);
        }

        finish(how);
        const isAnswer = words.trim() !== "";
        expect(sent()).toBe(isAnswer ? `Q1 (Button color) ${words.trim()}` : null);
        expect(find("board-question-Q1-answered") !== null).toBe(isAnswer);
      },
    ),
    { numRuns: 25 },
  );
});

describe("BoardQuestionCard", () => {
  it("Set finishes words left half-typed on Needs you", () => {
    leaveHalfTyped("round, like the avatars");
    mountCard();
    expect(sent()).toBeNull();

    finish("Set");
    expect(sent()).toBe("Q1 (Button color) round, like the avatars");
    expect(find("board-question-Q1-answered")).not.toBeNull();
  });

  it("folds when its pick is taken from outside the card, and Change opens it again", () => {
    mountCard();
    expect(find("board-question-Q1-answered")).toBeNull();

    takePickFromOutside();
    expect(find("board-question-Q1-answered")).not.toBeNull();

    act(() => find("board-question-Q1-change")?.click());
    expect(find("board-question-Q1-answered")).toBeNull();
    expect(find("board-question-Q1-text")).not.toBeNull();
  });

  it("shows the pick as the agent's own, before and after he takes it", () => {
    mountCard();
    expect(container?.textContent).toContain("My pick:Blue");
    act(() => find("board-question-Q1-pick")?.click());
    expect(find("board-question-Q1-answered")?.textContent).toContain("Agent's pick: Blue");
    expect(sent()).toBe('Q1 (Button color) yes: the agent\'s pick "Blue"');
  });

  it("shows the pick's own words, not only whose they are, on a phone", async () => {
    await page.viewport(390, 844);
    mountCard();
    takePickFromOutside();
    const answer = [...(container?.querySelectorAll<HTMLElement>("*") ?? [])].find(
      (element) =>
        element.textContent === "Agent's pick: Blue" && element.firstChild?.nodeType === 3,
    );
    const words = answer?.firstChild;
    if (!answer || !words) throw new Error("the folded card shows no answer");
    // As narrow as the line is beside a long name for Change.
    answer.style.width = "110px";
    const pick = document.createRange();
    pick.setStart(words, "Agent's pick: ".length);
    pick.setEnd(words, "Agent's pick: Blue".length);
    const [shown, box] = [pick.getBoundingClientRect(), answer.getBoundingClientRect()];
    expect(shown.right).toBeLessThanOrEqual(box.right + 1);
    expect(shown.bottom).toBeLessThanOrEqual(box.bottom + 1);
  });

  it("stays open while the cursor is in its answer box", () => {
    mountCard();
    act(() => find("board-question-Q1-text")?.focus());

    takePickFromOutside();
    expect(find("board-question-Q1-text")).not.toBeNull();
    expect(document.activeElement).toBe(find("board-question-Q1-text"));
  });
});
