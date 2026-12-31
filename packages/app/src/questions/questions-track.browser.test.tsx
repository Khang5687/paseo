import React, { act, createRef, useMemo, type ReactNode } from "react";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import type * as KeyboardControllerModule from "react-native-keyboard-controller";
import { Dimensions } from "react-native";
import { SafeAreaInsetsContext, SafeAreaProvider } from "react-native-safe-area-context";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  integer,
  lorem,
  oneof,
  record,
} from "fast-check";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { keptDictationKey } from "@/dictation/kept/store";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { raiseSheetKeyboard } from "@/test/phone-sheet";
import { middleOf, pressAt, setTouch } from "@/test/press";
import { spoken } from "@/test-utils/spoken-dictation";
import { useQuestionAnswerStore } from "./answer-store";
import { moveAnswersToMessageBox, showMessageBox } from "./message-box";
import { sendQuestionAnswers } from "./send-answers";
import { createPaneFocusContextValue, PaneFocusProvider } from "@/panels/pane-context";
import { focusWaitingBox } from "@/waiting-focus";
import { openQuestionPanelAt } from "./question-panel";
import { OpenQuestionsTrack } from "./questions-track";

/**
 * The questions bar's panel in the real menu engine: the popover a wide window gets and the body of
 * the sheet a phone gets, each with the keyboard up as well.
 */

const serverId = "track-host";
const agentId = "track-agent";

/** The keyboard as the popover hears it, which a browser never reports. */
const keyboard = vi.hoisted(() => {
  const listeners = new Map<string, Set<(event: { height: number }) => void>>();
  let height = 0;
  return {
    height: () => height,
    dismiss: vi.fn(() => Promise.resolve()),
    listen(name: string, listener: (event: { height: number }) => void) {
      const heard = listeners.get(name) ?? new Set();
      listeners.set(name, heard.add(listener));
      return { remove: () => heard.delete(listener) };
    },
    move(next: number) {
      height = next;
      const name = next > 0 ? "keyboardDidShow" : "keyboardDidHide";
      for (const listener of listeners.get(name) ?? []) listener({ height: next });
    },
  };
});
vi.mock("react-native-keyboard-controller", async (importOriginal) => ({
  ...(await importOriginal<typeof KeyboardControllerModule>()),
  KeyboardEvents: { addListener: keyboard.listen },
  KeyboardController: {
    isVisible: () => keyboard.height() > 0,
    state: () => ({ height: keyboard.height() }),
    dismiss: keyboard.dismiss,
  },
}));

// A factory runs before the imports of this file, so it has to load the sheet itself.
vi.mock("@gorhom/bottom-sheet", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import("@/test/phone-sheet")),
}));

const mouse = vi.hoisted(() => ({ isThere: true }));
vi.mock("@/hooks/pointer-capabilities", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hasFinePointer: () => mouse.isThere,
}));

// What a card shows of files and Markdown loads the whole composer.
vi.mock("@/questions/answer-files", () => ({
  AttachFilesButton: () => null,
  AnswerFileList: () => null,
}));

vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <div>{text}</div>,
}));
vi.mock("@/dictation/app-store", async () => ({
  dictationStore: (await import("@/test-utils/spoken-dictation")).spoken.store,
}));
vi.mock("@/questions/send-answers", () => ({
  sendQuestionAnswers: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/questions/message-box", () => ({
  moveAnswersToMessageBox: vi.fn(() => Promise.resolve(true)),
  showMessageBox: vi.fn(),
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: vi.fn(), useOptionalToast: () => null }));

const SEND_ROW = ["summary", "copy", "to-box", "send"].map((part) => `open-questions-${part}`);
/** What the composer under the pill takes from the window's foot. */
const COMPOSER_HEIGHT = 130;

/** How far a field's frame and ring reach around its text. */
const FOCUS_RING = 8;
/** Where the pill sits: over the composer, which rides the keyboard. */
const COMPOSER = {
  position: "absolute",
  left: 24,
  right: 24,
  bottom: COMPOSER_HEIGHT,
  display: "flex",
} as const;
const composerRef = createRef<HTMLDivElement>();
const queryClient = new QueryClient();
let root: Root;
let container: HTMLDivElement;

/** The window's edges take nothing, so only the panel and the keyboard decide. */
const NO_INSETS = {
  frame: { x: 0, y: 0, width: 0, height: 0 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};

function SheetHost({ clock, children }: { clock: number; children: ReactNode }) {
  const insets = useMemo(() => ({ ...NO_INSETS.insets, top: clock }), [clock]);
  return (
    <SafeAreaInsetsContext.Provider value={insets}>
      <BottomSheetModalProvider>{children}</BottomSheetModalProvider>
    </SafeAreaInsetsContext.Provider>
  );
}

function App({ clock = 0, children }: { clock?: number; children: ReactNode }) {
  return (
    <I18nextProvider i18n={i18n}>
      <SafeAreaProvider initialMetrics={NO_INSETS}>
        <ViewportProvider>
          <CoreRegistriesProvider>
            <QueryClientProvider client={queryClient}>
              <PortalProvider>
                <SheetHost clock={clock}>{children}</SheetHost>
              </PortalProvider>
            </QueryClientProvider>
          </CoreRegistriesProvider>
        </ViewportProvider>
      </SafeAreaProvider>
    </I18nextProvider>
  );
}

interface Room {
  width: number;
  height: number;
  keyboard: number;
  /** How much of the window's top the phone's clock takes. */
  clock?: number;
}

interface Asked {
  body: string;
  pick: string;
  answered: boolean;
  held: boolean;
}

const PANE_FOCUS = createPaneFocusContextValue({
  isWorkspaceFocused: true,
  isPaneFocused: true,
  onFocusPane: () => {},
});

const find = (testID: string) => document.querySelector<HTMLElement>(`[data-testid="${testID}"]`);

function element(testID: string): HTMLElement {
  const found = find(testID);
  if (!found) throw new Error(`${testID} is not on the screen`);
  return found;
}

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Runs the opening and the keyboard's move to their end: the row in one place for a while. */
async function settle() {
  let last = "";
  let still = 0;
  for (let count = 0; count < 240 && still < 8; count += 1) {
    await act(frame);
    // A panel with only held questions has no Send.
    const row = (
      find("open-questions-send") ?? find("open-questions-panel")
    )?.getBoundingClientRect();
    const now = row && row.top > 0 ? `${row.top}:${row.left}` : "";
    still = now !== "" && now === last ? still + 1 : 0;
    last = now;
  }
  if (still < 8) throw new Error("the panel never came to rest");
}

async function openPanel(
  asked: readonly Asked[],
  room: Room,
  open = () => element("open-questions-pill").click(),
) {
  act(() => root.render(null));
  keyboard.move(0);
  await page.viewport(room.width, room.height);
  await expect.poll(() => Dimensions.get("window").width).toBe(room.width);
  await expect.poll(() => Dimensions.get("window").height).toBe(room.height);

  const questions = asked.map(
    (question, index): AgentOpenQuestion => ({
      id: `Q${index}`,
      label: `Q${index}`,
      title: `Question ${index}`,
      body: question.body,
      pick: question.pick,
      askedAt: "2026-12-20T00:00:00Z",
      ...(question.answered ? { answer: { pick: true, text: "", updatedAt: 1 } } : null),
      ...(question.held
        ? { hold: { reason: question.body, heldAt: "2026-12-21T00:00:00Z" } }
        : null),
    }),
  );
  const agent = { id: agentId, serverId, openQuestions: questions } as unknown as Agent;
  act(() => {
    useQuestionAnswerStore.setState({ answers: {}, typing: {}, focusedCard: null });
    useDraftStore.setState({ drafts: {} });
    useSessionStore.getState().initializeSession(serverId, null);
    useSessionStore.getState().setAgents(serverId, new Map([[agentId, agent]]));
    root.render(
      <App clock={room.clock}>
        <div ref={composerRef} style={COMPOSER}>
          <PaneFocusProvider value={PANE_FOCUS}>
            <OpenQuestionsTrack serverId={serverId} agentId={agentId} />
          </PaneFocusProvider>
        </div>
      </App>,
    );
  });
  act(open);
  await settle();
}

const focusedID = () => document.activeElement?.getAttribute("data-testid");

/** The keyboard comes up: the composer with the pill rides it, and the sheet hears of it. */
async function raiseKeyboard(height: number) {
  if (height === keyboard.height()) return;
  composerRef.current?.style.setProperty("bottom", `${COMPOSER_HEIGHT + height}px`);
  act(() => {
    keyboard.move(height);
    raiseSheetKeyboard(height);
  });
  await settle();
}

/** Its whole box is on the screen, over the keyboard, with nothing on it that cuts it. */
function expectWhole(testID: string, room: Room) {
  const box = element(testID).getBoundingClientRect();
  expect(box.height, testID).toBeGreaterThan(0);
  const points: [number, number][] = [
    [box.left + 1, box.top + 1],
    [box.right - 1, box.bottom - 1],
  ];
  for (const [x, y] of points) {
    expect(y, testID).toBeLessThanOrEqual(room.height - room.keyboard);
    const seen = document.elementFromPoint(x, y);
    const row = element(testID).parentElement?.parentElement;
    expect(row?.contains(seen), `${testID} at ${x},${y}`).toBe(true);
  }
}

const scroller = () => element("open-questions-panel-scroll");

/** The whole field with its ring is in the part of the panel that scrolls. */
function expectInList(field: HTMLElement) {
  const box = field.getBoundingClientRect();
  const list = scroller().getBoundingClientRect();
  expect(box.top - FOCUS_RING).toBeGreaterThanOrEqual(list.top);
  expect(box.bottom + FOCUS_RING).toBeLessThanOrEqual(list.bottom);
}

const cards = (count: number, held = false): Asked[] =>
  Array.from({ length: count }, () => ({
    body: "Which one do you want? ".repeat(8),
    pick: "the first one",
    answered: false,
    held,
  }));

const TWO_ROOMS: [string, Room][] = [
  ["a phone", { width: 390, height: 844, keyboard: 336 }],
  ["a tablet on its side", { width: 1180, height: 820, keyboard: 400 }],
];

function scrollTo(top: number) {
  act(() => {
    scroller().scrollTop = top;
  });
}

const askedQuestions = array(
  record({
    body: lorem({ maxCount: 60 }),
    pick: lorem({ maxCount: 12 }),
    answered: boolean(),
    held: boolean(),
  }),
  { minLength: 1, maxLength: 12 },
  // One that is not held, or the panel has nothing to send.
).filter((asked) => asked.some((question) => !question.held));

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  container.style.cssText = "position:fixed;inset:0;";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  await spoken.reset();
  mouse.isThere = true;
});

// First in this file: the app looks for kept recordings once per run.
it("shows a recording kept from before for a question that closed since, in a chat with no other", async () => {
  const key = keptDictationKey(serverId, `question:${agentId}:Q9`);
  spoken.backend.records.set(key, {
    key,
    agentId,
    format: "audio/pcm;rate=16000;bits=16",
    error: "The host was not connected.",
    savedAt: 1,
    segments: [btoa("some sound")],
  });
  act(() => {
    useSessionStore.getState().initializeSession(serverId, null);
    const agent = { id: agentId, serverId, openQuestions: [] } as unknown as Agent;
    useSessionStore.getState().setAgents(serverId, new Map([[agentId, agent]]));
    root.render(
      <App>
        <PaneFocusProvider value={PANE_FOCUS}>
          <OpenQuestionsTrack serverId={serverId} agentId={agentId} />
        </PaneFocusProvider>
      </App>,
    );
  });
  await expect.poll(() => find("open-questions-pill")).not.toBeNull();
  act(() => element("open-questions-pill").click());
  await expect.poll(() => find("open-question-Q9-gone")).not.toBeNull();
  expect(find("dictation-bar")).not.toBeNull();
});

describe("a recording in the panel", () => {
  const room = { width: 360, height: 792, keyboard: 0 };
  const spokenKey = `question:${serverId}:${agentId}:Q0`;

  async function landWords(words: string) {
    spoken.hear(words);
    await act(() => spoken.store.confirm(spokenKey, { autoSend: false }));
    await act(() => spoken.whenStatus(spokenKey, "idle"));
    await settle();
  }

  async function talkToFirst({ isTyping = false } = {}) {
    await openPanel(cards(5), room);
    if (isTyping) act(() => element("open-question-Q0-text").focus());
    // The panel sends the keyboard away too when it opens.
    keyboard.dismiss.mockClear();
    // The field stands right over the row with Send, where nothing taller fits.
    const field = element("open-question-Q0-text-container").getBoundingClientRect();
    scrollTo(field.bottom - scroller().getBoundingClientRect().bottom);
    act(() => element("open-question-Q0-text-mic").click());
    await act(() => spoken.whenStatus(spokenKey, "recording"));
    act(() => spoken.talk());
    await settle();
  }

  it("is whole over the row with Send, and so is a failed one, which is taller", async () => {
    await talkToFirst();
    expectWhole("dictation-bar", room);
    const height = element("dictation-bar").offsetHeight;
    spoken.hear(null);
    await act(() => spoken.store.confirm(spokenKey, { autoSend: false }));
    await act(() => spoken.whenStatus(spokenKey, "failed"));
    await settle();
    expect(element("dictation-bar").offsetHeight).toBeGreaterThan(height);
    expectWhole("dictation-bar", room);
  });

  it("is whole too when he was typing in that field, and the keyboard is sent away", async () => {
    await talkToFirst({ isTyping: true });
    expectWhole("dictation-bar", room);
    expect(keyboard.dismiss).toHaveBeenCalled();
  });

  it("leaves the cursor in the field he types in when the words land, with a mouse", async () => {
    await talkToFirst();
    act(() => element("open-question-Q1-text").focus());
    await landWords("round");
    expect(focusedID()).toBe("open-question-Q1-text");
  });

  it("leaves the list where he scrolled it when the words land, on a touch screen", async () => {
    mouse.isThere = false;
    await talkToFirst();
    scrollTo(scroller().scrollHeight);
    await settle();
    const place = scroller().scrollTop;
    await landWords("round, ".repeat(30));
    expect(scroller().scrollTop).toBeGreaterThanOrEqual(place - 1);
  });
});

describe("answers in the message box", () => {
  const room = { width: 360, height: 792, keyboard: 0 };
  const write = (text: string) =>
    act(() =>
      useDraftStore
        .getState()
        .replaceDraftText({ draftKey: buildDraftStoreKey({ serverId, agentId }), text }),
    );

  it("the button closes the panel and shows the box, and waits for an answer first", async () => {
    await openPanel(cards(2), room);
    expect(element("open-questions-to-box").getAttribute("aria-disabled")).toBe("true");
    act(() => element("open-question-Q0-pick").click());
    act(() => element("open-questions-to-box").click());
    await expect.poll(() => find("open-questions-panel")).toBeNull();
    expect(moveAnswersToMessageBox).toHaveBeenCalledOnce();
    expect(showMessageBox).toHaveBeenCalledWith(serverId, agentId);
  });

  it("leave the counts, and the pill names them once no other question is open", async () => {
    await openPanel(cards(2), room);
    write("Q0 (Question 0) round");
    expect(element("open-questions-summary").textContent).toContain("0 of 1");
    expect(element("open-questions-pill").textContent).toContain("1 open question");
    write("Q0 (Question 0) round\nQ1 (Question 1) square");
    expect(find("open-questions-send")).toBeNull();
    expect(element("open-questions-pill").textContent).toContain("In your message box · Q0 · Q1");
  });
});

describe("Send when nothing is answered", () => {
  const room = { width: 360, height: 792, keyboard: 0 };
  const send = () => element("open-questions-send");

  beforeEach(() => vi.mocked(sendQuestionAnswers).mockClear());

  it("sends the pick of the one open question with one tap", async () => {
    await openPanel(cards(1), room);
    expect(send().textContent).toBe("Send the pick");
    act(() => send().click());
    expect(sendQuestionAnswers).toHaveBeenCalledOnce();
    const { questions, answerFor, press } = vi.mocked(sendQuestionAnswers).mock.calls[0][0];
    expect(press).toBe("tap");
    expect(questions.map((question) => [question.id, answerFor(question)?.pick])).toEqual([
      ["Q0", true],
    ]);
    // Taken on the card too: a Send that fails leaves it there.
    expect(find("open-question-Q0-answered")).not.toBeNull();
  });

  it("sends no answer that waits in the message box with it", async () => {
    await openPanel(cards(2), room);
    act(() => {
      element("open-question-Q0-pick").click();
      useDraftStore.getState().replaceDraftText({
        draftKey: buildDraftStoreKey({ serverId, agentId }),
        text: "Q0 (Question 0) go with your pick",
      });
    });
    await expect.poll(() => send().textContent).toBe("Send the pick");
    act(() => send().click());
    const { questions } = vi.mocked(sendQuestionAnswers).mock.calls[0][0];
    expect(questions.map(({ id }) => id)).toEqual(["Q1"]);
  });

  it("only says Send, and is off, with more than one open", async () => {
    await openPanel(cards(2), room);
    expect(send().textContent).toBe("Send");
    expect(send().getAttribute("aria-disabled")).toBe("true");
    act(() => element("open-question-Q1-pick").click());
    expect(send().textContent).toBe("Send 1 answer");
    expect(send().getAttribute("aria-disabled")).not.toBe("true");
  });

  it("only says Send, and is off, for one question without a pick", async () => {
    await openPanel([{ ...cards(1)[0], pick: "" }], room);
    expect(send().textContent).toBe("Send");
    expect(send().getAttribute("aria-disabled")).toBe("true");
  });

  it("leaves the pick alone once he types or speaks an answer of his own", async () => {
    await openPanel(cards(1), room);
    await userEvent.fill(element("open-question-Q0-text"), "square");
    expect(send().textContent).not.toBe("Send the pick");
    await userEvent.clear(element("open-question-Q0-text"));
    await expect.poll(() => send().textContent).toBe("Send the pick");
    act(() => element("open-question-Q0-text-mic").click());
    await act(() => spoken.whenStatus(`question:${serverId}:${agentId}:Q0`, "recording"));
    expect(send().textContent).toBe("Send");
  });
});

/** The room the list leaves above its first card. */
const TOP_ROOM = 8;
const topInList = (questionId: string) => {
  const place =
    find(`open-question-${questionId}`) ?? element(`open-question-${questionId}-answered`);
  return place.getBoundingClientRect().top - scroller().getBoundingClientRect().top;
};
const expectAtTop = (questionId: string) =>
  expect.poll(() => Math.abs(topInList(questionId) - TOP_ROOM)).toBeLessThanOrEqual(1);

describe("a question tapped in the chat", () => {
  const room = { width: 360, height: 792, keyboard: 0 };
  const tapQuestion = (questionId: string) => () =>
    openQuestionPanelAt({ serverId, agentId }, questionId);

  it.each(TWO_ROOMS)("opens the panel at its card, on %s", async (_name, { width, height }) => {
    await openPanel(cards(9), { width, height, keyboard: 0 }, tapQuestion("Q5"));
    await expectAtTop("Q5");
    expect(find("open-question-Q5-lit")).not.toBeNull();
    expect(focusedID()).not.toBe("open-question-Q5-text");
  });

  it("brings the open panel to another card, and leaves the list alone once he scrolls", async () => {
    await openPanel(cards(9), room, tapQuestion("Q5"));
    await expectAtTop("Q5");
    act(tapQuestion("Q2"));
    await expectAtTop("Q2");
    scrollTo(0);
    await settle();
    // The card folds, which moves the ones under it.
    act(() => element("open-question-Q0-pick").click());
    await expect.poll(() => find("open-question-Q0-answered")).not.toBeNull();
    await settle();
    expect(scroller().scrollTop).toBe(0);
  });

  it("opens at the top when he opens the panel by its bar after that", async () => {
    await openPanel(cards(9), room, tapQuestion("Q5"));
    await openPanel(cards(9), room);
    expect(scroller().scrollTop).toBe(0);
    expect(find("open-question-Q5-lit")).toBeNull();
  });
});

describe("how many stay open", () => {
  const room = { width: 360, height: 792, keyboard: 0 };
  const goOn = () => act(() => element("open-questions-next-open").click());
  const asked = (count: number, answered: readonly number[]) => {
    const list = cards(count);
    for (const index of answered) list[index].answered = true;
    return list;
  };

  it("goes to the next card without an answer, and round again", async () => {
    await openPanel(asked(8, [0, 2, 4, 5]), room);
    expect(element("open-questions-next-open").textContent).toBe("4 stay open");
    goOn();
    await expectAtTop("Q1");
    goOn();
    await expectAtTop("Q3");
    goOn();
    await expect.poll(() => find("open-question-Q6-lit")).not.toBeNull();
    goOn();
    // The list ends before this one can stand at its top, and the button still gets there.
    await expect.poll(() => find("open-question-Q7-lit")).not.toBeNull();
    await settle();
    goOn();
    await expectAtTop("Q1");
  });

  it("goes on from where he scrolled to", async () => {
    await openPanel(asked(9, [5]), room);
    goOn();
    await expectAtTop("Q1");
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    scrollTo(scroller().scrollTop + topInList("Q4"));
    await settle();
    goOn();
    await expectAtTop("Q6");
  });

  it("is only words with one question, or none left open", async () => {
    await openPanel(cards(1), room);
    expect(element("open-questions-summary").textContent).toBe("0 of 1 answered · 1 stay open");
    expect(find("open-questions-next-open")).toBeNull();
    await openPanel(asked(2, [0, 1]), room);
    expect(element("open-questions-summary").textContent).toBe("2 of 2 answered · 0 stay open");
    expect(find("open-questions-next-open")).toBeNull();
  });
});

const keyboardHeight = (max: number) =>
  oneof(integer({ min: 0, max: 0 }), integer({ min: 200, max }));

const ROOMS = {
  "a phone": record({
    width: integer({ min: 320, max: 430 }),
    height: integer({ min: 640, max: 932 }),
    keyboard: keyboardHeight(336),
    clock: integer({ min: 0, max: 60 }),
  }),
  "a tablet and a computer": record({
    width: integer({ min: 820, max: 1440 }),
    height: integer({ min: 620, max: 1180 }),
    keyboard: keyboardHeight(400),
  }),
};

test("rule: on a phone the sheet stays under the clock, however much he has to answer", async () => {
  await assertProperty(
    asyncProperty(askedQuestions, ROOMS["a phone"], async (asked, room) => {
      await openPanel(asked, room);
      await raiseKeyboard(room.keyboard);
      expect(element("phone-sheet").getBoundingClientRect().top).toBeGreaterThanOrEqual(room.clock);
    }),
    { numRuns: 12 },
  );
}, 120_000);

describe("the row with Send in the panel of the questions bar", () => {
  it.each(Object.entries(ROOMS))(
    "rule: it is whole on the screen on %s, whatever the questions and wherever he scrolled",
    async (_name, rooms) => {
      await assertProperty(
        asyncProperty(askedQuestions, rooms, async (asked, room) => {
          await openPanel(asked, room);
          await raiseKeyboard(room.keyboard);
          for (const part of SEND_ROW) expectWhole(part, room);

          // The list ends over the row, so its last card can be read whole.
          scrollTo(scroller().scrollHeight);
          await settle();
          for (const part of SEND_ROW) expectWhole(part, room);
          expect(
            element("open-questions-panel").getBoundingClientRect().bottom,
          ).toBeLessThanOrEqual(element("open-questions-summary").getBoundingClientRect().top + 1);
        }),
        { numRuns: 12 },
      );
    },
    120_000,
  );

  it.each(TWO_ROOMS)(
    "keeps the field he types in on the screen with it on %s",
    async (_name, room) => {
      await openPanel(cards(5), room);
      for (const index of [4, 0, 2]) {
        const field = element(`open-question-Q${index}-text`);
        act(() => field.focus());
        await raiseKeyboard(room.keyboard);
        expectInList(field);
        for (const part of SEND_ROW) expectWhole(part, room);
      }
    },
    60_000,
  );

  it.each(TWO_ROOMS)(
    "keeps the field on the screen while his words make it taller on %s",
    async (_name, room) => {
      await openPanel(cards(5), room);
      const field = element("open-question-Q1-text") as HTMLTextAreaElement;
      act(() => field.focus());
      await raiseKeyboard(room.keyboard);
      const short = field.getBoundingClientRect().height;
      const grow = async () => {
        for (const words of ["no", "no,\nthe\nother", "no,\nthe\nother\none\nplease"]) {
          await userEvent.fill(field, words);
          await settle();
          expectInList(field);
        }
        expect(field.getBoundingClientRect().height).toBeGreaterThan(short);
      };
      // He scrolled it to the top himself: there is room under it, so the list stays.
      const above = field.getBoundingClientRect().top - FOCUS_RING;
      scrollTo(scroller().scrollTop + above - scroller().getBoundingClientRect().top);
      await settle();
      const place = scroller().scrollTop;
      await grow();
      expect(scroller().scrollTop).toBeCloseTo(place, -1);

      // And down to the row, where every new line would go under it.
      await userEvent.fill(field, "no");
      await settle();
      const under = field.getBoundingClientRect().bottom + FOCUS_RING;
      scrollTo(scroller().scrollTop + under - scroller().getBoundingClientRect().bottom);
      await settle();
      await grow();
    },
    60_000,
  );

  it.each(
    TWO_ROOMS.flatMap(([name, room]) => [
      // A press takes the cursor out of the field in a browser, and not on iOS and Android.
      { name, room, cursor: "still in another card" },
      { name, room, cursor: "gone" },
    ]),
  )(
    "leaves the list where he scrolled it when he takes a pick on $name, the cursor $cursor",
    async ({ room, cursor }) => {
      await openPanel(cards(6), room);
      const field = element("open-question-Q0-text");
      act(() => field.focus());
      await raiseKeyboard(room.keyboard);
      scrollTo(scroller().scrollHeight);
      await settle();
      const before = scroller().scrollTop;
      if (cursor === "gone") act(() => field.blur());
      act(() => element("open-question-Q5-pick").click());
      await settle();
      const end = () => scroller().scrollHeight - scroller().clientHeight;
      expect(scroller().scrollTop).toBeCloseTo(Math.min(before, end()), -1);

      // The keyboard goes, and he is still where he was.
      const place = scroller().scrollTop;
      await raiseKeyboard(0);
      expect(scroller().scrollTop).toBeCloseTo(Math.min(place, end()), -1);
    },
    60_000,
  );

  it("scrolls to the last of many held questions, with nothing to send", async () => {
    const room = { width: 390, height: 844, keyboard: 0 };
    await openPanel(cards(12, true), room);
    expect(find("open-questions-send")).toBeNull();
    const list = scroller().getBoundingClientRect();
    expect(list.bottom).toBeLessThanOrEqual(room.height);
    scrollTo(scroller().scrollHeight);
    await settle();
    const last = element("held-question-Q11").getBoundingClientRect();
    expect(last.top).toBeGreaterThanOrEqual(list.top);
    expect(last.bottom).toBeLessThanOrEqual(list.bottom + 1);
  });

  it("stands over the pill again after the keyboard came up on a tablet", async () => {
    const room = { width: 820, height: 1180, keyboard: 400 };
    await openPanel(cards(1), room);
    await raiseKeyboard(room.keyboard);
    const panel = element("open-questions-pill-panel").getBoundingClientRect();
    const pill = element("open-questions-pill").getBoundingClientRect();
    expect(panel.bottom).toBeLessThanOrEqual(pill.top);
    expect(pill.top - panel.bottom).toBeLessThan(24);
  });
});

it.each(TWO_ROOMS)(
  "rule: a quick second press on a pick does not answer the question that comes up under it (%s)",
  async (name, room) => {
    const asked = cards(8);
    // Longer than the next by what stays of a card when it folds.
    asked[0]!.body += "And why? ".repeat(name === "a phone" ? 18 : 16);
    await openPanel(asked, room);
    const hand = name === "a phone" ? "touch" : "mouse";
    if (hand === "touch") await setTouch(true);
    const point = middleOf(element("open-question-Q0-pick"));
    await pressAt(hand, point);
    await expect.poll(() => find("open-question-Q0-answered")).not.toBeNull();
    const next = element("open-question-Q1-pick");
    await expect
      .poll(() => next.contains(document.elementFromPoint(point.x, point.y)), {
        timeout: 300,
        message: `${JSON.stringify(point)} on ${JSON.stringify(next.getBoundingClientRect())}`,
      })
      .toBe(true);
    await pressAt(hand, point);
    await settle();
    expect(find("open-question-Q1-answered")).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await pressAt(hand, point);
    await expect.poll(() => find("open-question-Q1-answered")).not.toBeNull();
    await setTouch(false);
  },
);

describe("answering with the keyboard alone", () => {
  const room = { width: 1440, height: 900, keyboard: 0 };
  const openFields = (asked: readonly Asked[]) =>
    asked.flatMap((question, index) =>
      question.held || question.answered ? [] : [`open-question-Q${index}-text`],
    );
  const goToAnswer = () =>
    focusWaitingBox({ serverId, agentId, kind: "questions" }, () => undefined);

  it("rule: each answer moves the cursor to the next open question, and the last one to Send", async () => {
    await assertProperty(
      asyncProperty(askedQuestions, async (asked) => {
        const waiting = openFields(asked);
        if (waiting.length === 0) return;
        await openPanel(asked, room, goToAnswer);
        for (const field of waiting) {
          expect(focusedID()).toBe(field);
          await userEvent.keyboard("mine{Enter}");
          await settle();
        }
        expect(focusedID()).toBe("open-questions-send");
      }),
      { numRuns: 8 },
    );
  }, 120_000);

  it("moves on from a pick taken with the keyboard, and stays put for the mouse", async () => {
    await openPanel(cards(3), room, goToAnswer);
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    expect(focusedID()).toBe("open-question-Q0-pick");
    await userEvent.keyboard(" ");
    await settle();
    expect(focusedID()).toBe("open-question-Q1-text");

    await userEvent.click(element("open-question-Q1-pick"));
    await settle();
    expect(find("open-question-Q1-answered")).not.toBeNull();
    expect(focusedID()).not.toBe("open-question-Q2-text");
  });

  /** Real key events, in the order a fast typist makes them: a letter comes up after Enter is down. */
  const sendKey = (type: "keyDown" | "keyUp", key: "n" | "Enter", autoRepeat = false) => {
    const isEnter = key === "Enter";
    const typed = isEnter ? "\r" : key;
    return (cdp() as unknown as { send(name: string, event: object): Promise<void> }).send(
      "Input.dispatchKeyEvent",
      {
        type,
        key,
        code: isEnter ? "Enter" : "KeyN",
        windowsVirtualKeyCode: isEnter ? 13 : 78,
        ...(type === "keyDown" ? { text: typed } : {}),
        autoRepeat,
      },
    );
  };

  it("does not send, or finish the next half answer, with an Enter that is still held", async () => {
    vi.mocked(sendQuestionAnswers).mockClear();
    const answerAndHoldEnter = async () => {
      await userEvent.keyboard("mi");
      await sendKey("keyDown", "n");
      await sendKey("keyDown", "Enter");
      await sendKey("keyUp", "n");
      await settle();
      for (let repeat = 0; repeat < 4; repeat += 1) {
        await sendKey("keyDown", "Enter", true);
        await settle();
      }
    };
    await openPanel(cards(2), room, goToAnswer);
    const { sessions, setAgents } = useSessionStore.getState();
    const agent = sessions[serverId]?.agents.get(agentId) as Agent;
    const half = { pick: false, draft: true, text: "half", updatedAt: 5 };
    const openQuestions = agent.openQuestions?.map((question, index) =>
      index === 1 ? { ...question, answer: half } : question,
    );
    act(() => setAgents(serverId, new Map([[agentId, { ...agent, openQuestions } as Agent]])));
    await settle();

    await answerAndHoldEnter();
    expect(focusedID()).toBe("open-question-Q1-text");
    expect(find("open-question-Q1-answered")).toBeNull();
    await sendKey("keyUp", "Enter");

    await answerAndHoldEnter();
    expect(focusedID()).toBe("open-questions-send");
    expect(sendQuestionAnswers).not.toHaveBeenCalled();
    await sendKey("keyUp", "Enter");
    await userEvent.keyboard("{Enter}");
    expect(sendQuestionAnswers).toHaveBeenCalledOnce();
  });
});
