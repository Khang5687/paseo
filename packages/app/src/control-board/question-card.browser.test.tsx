import { QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  integer,
  oneof,
  option,
  property,
  string,
} from "fast-check";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { queryClient } from "@/data/query-client";
import { questionKey, type NeedsYouChat } from "@/needs-you/model";
import { showMessageBox } from "@/questions/message-box";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { useAnswerFor } from "@/needs-you/send-every-chat";
import { buildAnswerMessage } from "@/questions/answer-message";
import {
  questionAnswerScopeKey,
  saveQuestionAnswer,
  useQuestionAnswerStore,
} from "@/questions/answer-store";
import { addClosedQuestion, resetBoardPlace } from "./place-store";
import { BoardQuestionCard } from "./question-card";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// The message box loads the whole composer.
vi.mock("@/questions/message-box", () => ({ showMessageBox: vi.fn() }));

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

const CLOSED_CHAT: NeedsYouChat = {
  key: `${SERVER_ID}:chat`,
  serverId: SERVER_ID,
  workspaceId: "chat",
  projectId: null,
  projectName: null,
  title: "Chat",
  waitingSince: null,
  questionGroups: [{ agentId: AGENT_ID, questions: [QUESTION] }],
  permissions: [],
  waitingCommands: [],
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
  act(() =>
    root?.render(
      <QueryClientProvider client={queryClient}>
        <Card />
      </QueryClientProvider>,
    ),
  );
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
  return buildAnswerMessage([QUESTION], ({ id }) => answers?.[id], true)?.text ?? null;
}

function unmountCard() {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  useQuestionAnswerStore.setState({ answers: {} });
  resetBoardPlace();
}

/** One press of a key after the other, or a paste: the box has the cursor and gets these words. */
function typeWords(words: string): void {
  const box = find("board-question-Q1-text");
  if (!(box instanceof HTMLTextAreaElement)) throw new Error("No box");
  act(() => box.focus());
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(box, words);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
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

/** Words he finished on Needs you, in the chat or on another device. */
function finishWordsOutside(text: string) {
  act(() =>
    saveQuestionAnswer({
      serverId: SERVER_ID,
      agentId: AGENT_ID,
      questionId: QUESTION.id,
      answer: { pick: false, text, files: [] },
    }),
  );
}

it("rule: a card folds when its answer is finished elsewhere, and never while he types in it", () => {
  const finishedWords = oneof(
    constantFrom("dark blue", "Đổi màu nhé", "🙂", "why?", "one\ntwo", "x".repeat(300)),
    string().map((words) => `${words}.`),
  );
  const finishedElsewhere = option(finishedWords, { nil: "pick" });
  assertProperty(
    property(
      option(constantFrom("half a word", "🙂", "x".repeat(300))),
      array(finishedElsewhere, { minLength: 1, maxLength: 3 }),
      boolean(),
      boolean(),
      (halfTyped, finishes, opensAgain, cursorInBox) => {
        unmountCard();
        mountCard();
        if (halfTyped !== null) leaveHalfTyped(halfTyped);
        expect(find("board-question-Q1-answered")).toBeNull();
        for (const [index, words] of finishes.entries()) {
          // The same answer coming in again is no news.
          if (index > 0 && words === finishes[index - 1]) continue;
          if (cursorInBox) act(() => find("board-question-Q1-text")?.focus());
          if (words === "pick") takePickFromOutside();
          else finishWordsOutside(words);
          expect(find("board-question-Q1-answered") !== null).toBe(!cursorInBox);
          if (opensAgain && !cursorInBox) {
            act(() => find("board-question-Q1-change")?.click());
            expect(find("board-question-Q1-answered")).toBeNull();
          }
        }
      },
    ),
    { numRuns: 25 },
  );
});

it("rule: Set always does something: it finishes his words, or shows him where they go", () => {
  assertProperty(
    property(oneof(constantFrom("", " ", "\n", "ok", "Đổi màu nhé 🙂"), string()), (words) => {
      unmountCard();
      mountCard();
      if (words) leaveHalfTyped(words);
      finish("Set");
      const box = find("board-question-Q1-text");
      const wasFinished = find("board-question-Q1-answered") !== null;
      expect(wasFinished).toBe(words.trim() !== "");
      if (!wasFinished) expect(document.activeElement).toBe(box);
    }),
    { numRuns: 25 },
  );
});

/** How high the words are in the box's font and width when nothing cuts them. */
function heightOnPaper(box: HTMLElement, words: string): number {
  const look = getComputedStyle(box);
  const { font, lineHeight, letterSpacing } = look;
  const paper = document.createElement("div");
  // To the fraction of a pixel: rounded, a line that just fits breaks on one of the two only.
  const width = [look.paddingLeft, look.paddingRight, look.borderLeftWidth, look.borderRightWidth]
    .map(Number.parseFloat)
    .reduce((left, side) => left - side, box.getBoundingClientRect().width);
  Object.assign(paper.style, { font, lineHeight, letterSpacing, width: `${width}px` });
  Object.assign(paper.style, { whiteSpace: "pre-wrap", overflowWrap: "break-word" });
  paper.textContent = words;
  document.body.append(paper);
  const height = paper.clientHeight;
  paper.remove();
  return height;
}

it("rule: the box grows with his words, so up to four lines of them show whole", () => {
  const lines = oneof(
    constantFrom(
      "ok",
      "Đổi màu nhé 🙂",
      "a much longer answer that goes over the end of the line ",
    ),
    string({ maxLength: 40 }),
  );
  assertProperty(
    property(
      array(lines, { minLength: 1, maxLength: 12 }),
      constantFrom(" ", "\n"),
      integer({ min: 280, max: 900 }),
      (parts, between, width) => {
        unmountCard();
        leaveHalfTyped(parts.join(between));
        mountCard();
        if (container) container.style.width = `${width}px`;
        const box = find("board-question-Q1-text");
        if (!box) throw new Error("No box");
        const line = Number.parseFloat(getComputedStyle(box).lineHeight);
        const whole = heightOnPaper(box, parts.join(between));
        expect(box.clientHeight).toBeGreaterThanOrEqual(Math.min(whole, line * 4) - 1);
        // From the fifth line on the box scrolls, so the question over it keeps its room.
        const { paddingTop, paddingBottom } = getComputedStyle(box);
        const padding = Number.parseFloat(paddingTop) + Number.parseFloat(paddingBottom);
        expect(box.clientHeight).toBeLessThanOrEqual(line * 4 + padding + 1);
      },
    ),
    { numRuns: 25 },
  );
});

describe("BoardQuestionCard", () => {
  it("folds when words finished on another device come in, and Change opens it again", () => {
    mountCard();
    finishWordsOutside("round, like the avatars");
    expect(find("board-question-Q1-answered")?.textContent).toContain("round, like the avatars");

    act(() => find("board-question-Q1-change")?.click());
    expect(find("board-question-Q1-answered")).toBeNull();
  });

  it.each([null, "half a word from the phone"])(
    "stays open when he leaves the box with his words in it (from elsewhere meanwhile: %s)",
    (elsewhere) => {
      mountCard();
      typeWords("dark blue");
      if (elsewhere) leaveHalfTyped(elsewhere);
      act(() => find("board-question-Q1-text")?.blur());

      expect(find("board-question-Q1-answered")).toBeNull();
      expect((find("board-question-Q1-text") as HTMLTextAreaElement).value).toBe("dark blue");
      expect(sent()).toBe("Q1 (Button color) dark blue");
    },
  );

  it("answers nothing by Enter once the question closed under his hands", () => {
    addClosedQuestion({
      key: questionKey(SERVER_ID, AGENT_ID, QUESTION.id),
      words: "dark blue",
      agentId: AGENT_ID,
      question: QUESTION,
      chat: CLOSED_CHAT,
      after: [],
      groupIndex: 0,
      chatIndex: 0,
    });
    mountCard();
    finish("Enter");

    expect(sent()).toBeNull();
    expect(find("board-question-Q1-closed")).not.toBeNull();
    expect((find("board-question-Q1-text") as HTMLTextAreaElement).value).toBe("dark blue");
  });

  it("shows an answer of three lines whole in its box", () => {
    leaveHalfTyped("Two columns.\nThe list on the left.\nThe chat on the right.");
    mountCard();
    const box = find("board-question-Q1-text");
    if (!box) throw new Error("No box");
    expect(box.clientHeight).toBeGreaterThanOrEqual(box.scrollHeight - 1);
    expect(box.clientHeight).toBeGreaterThan(60);
  });

  it("puts the cursor in the empty box when he presses Set", () => {
    mountCard();
    finish("Set");
    expect(document.activeElement).toBe(find("board-question-Q1-text"));
  });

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

  it("adds his words to a pick, and Change takes the pick back and keeps them", () => {
    mountCard();
    act(() => find("board-question-Q1-pick")?.click());
    act(() => find("board-question-Q1-add-words")?.click());
    expect(document.activeElement).toBe(find("board-question-Q1-text"));
    expect(find("board-question-Q1-pick")?.textContent).toContain("Pick taken");
    typeWords("a darker one");
    finish("Set");
    const both = 'Q1 (Button color) go with the agent\'s pick "Blue", and in my own words: ';
    expect(sent()).toBe(`${both}a darker one`);
    const folded = find("board-question-Q1-answered")?.textContent;
    expect(folded).toContain("Agent's pick: Blue");
    expect(folded).toContain("You added: a darker one");

    act(() => find("board-question-Q1-change")?.click());
    expect((find("board-question-Q1-text") as HTMLTextAreaElement).value).toBe("a darker one");
    finish("Set");
    expect(sent()).toBe("Q1 (Button color) a darker one");
  });

  it("offers no keys while the answer stands in the chat's message box, only the way there", () => {
    const agent = { id: AGENT_ID, serverId: SERVER_ID, openQuestions: [QUESTION] };
    act(() => {
      useSessionStore.getState().initializeSession(SERVER_ID, null);
      useSessionStore
        .getState()
        .setAgents(SERVER_ID, new Map([[AGENT_ID, agent as unknown as Agent]]));
      useDraftStore.getState().replaceDraftText({
        draftKey: buildDraftStoreKey({ serverId: SERVER_ID, agentId: AGENT_ID }),
        text: "Q1 (Button color) blue",
      });
    });
    mountCard();
    expect(find("board-question-Q1-in-box")).not.toBeNull();
    expect(find("board-question-Q1-pick")).toBeNull();
    expect(find("board-question-Q1-text")).toBeNull();
    act(() => find("board-question-Q1-show-box")?.click());
    expect(showMessageBox).toHaveBeenCalledWith(SERVER_ID, AGENT_ID);
    act(() => {
      useDraftStore.setState({ drafts: {} });
      useSessionStore.getState().clearSession(SERVER_ID);
    });
    expect(find("board-question-Q1-pick")).not.toBeNull();
  });

  it("shows the pick as the agent's own, before and after he takes it", async () => {
    mountCard();
    // The pick is Markdown, whose engine loads after the card.
    await vi.waitFor(() => expect(container?.textContent).toContain("My pick:Blue"));
    act(() => find("board-question-Q1-pick")?.click());
    expect(find("board-question-Q1-answered")?.textContent).toContain("Agent's pick: Blue");
    expect(sent()).toBe('Q1 (Button color) go with the agent\'s pick "Blue"');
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
