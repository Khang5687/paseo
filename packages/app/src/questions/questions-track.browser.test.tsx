import React, { act, createRef, type ReactNode } from "react";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import type * as KeyboardControllerModule from "react-native-keyboard-controller";
import { Dimensions } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { raiseSheetKeyboard } from "@/test/phone-sheet";
import { useQuestionAnswerStore } from "./answer-store";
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
    dismiss: () => Promise.resolve(),
  },
}));

// A factory runs before the imports of this file, so it has to load the sheet itself.
vi.mock("@gorhom/bottom-sheet", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import("@/test/phone-sheet")),
}));

// What a card shows of files and Markdown loads the whole composer.
vi.mock("@/questions/answer-files", () => ({
  AttachFilesButton: () => null,
  AnswerFileList: () => null,
}));

vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <div>{text}</div>,
}));
vi.mock("@/questions/send-answers", () => ({ sendQuestionAnswers: vi.fn() }));
vi.mock("@/contexts/toast-context", () => ({ useToast: vi.fn() }));

const SEND_ROW = ["open-questions-summary", "open-questions-copy", "open-questions-send"];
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

function App({ children }: { children: ReactNode }) {
  return (
    <I18nextProvider i18n={i18n}>
      <SafeAreaProvider initialMetrics={NO_INSETS}>
        <ViewportProvider>
          <CoreRegistriesProvider>
            <QueryClientProvider client={queryClient}>
              <PortalProvider>
                <BottomSheetModalProvider>{children}</BottomSheetModalProvider>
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
}

interface Asked {
  body: string;
  pick: string;
  answered: boolean;
  held: boolean;
}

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
    const row = find("open-questions-send")?.getBoundingClientRect();
    const now = row && row.top > 0 ? `${row.top}:${row.left}` : "";
    still = now !== "" && now === last ? still + 1 : 0;
    last = now;
  }
  if (still < 8) throw new Error("the panel never came to rest");
}

async function openPanel(asked: readonly Asked[], room: Room) {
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
    useSessionStore.getState().initializeSession(serverId, null);
    useSessionStore.getState().setAgents(serverId, new Map([[agentId, agent]]));
    root.render(
      <App>
        <div ref={composerRef} style={COMPOSER}>
          <OpenQuestionsTrack serverId={serverId} agentId={agentId} />
        </div>
      </App>,
    );
  });
  act(() => element("open-questions-pill").click());
  await settle();
}

/** The keyboard comes up: the composer with the pill rides it, and the sheet hears of it. */
async function raiseKeyboard(height: number) {
  if (height === 0) return;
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

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const keyboardHeight = (max: number) =>
  oneof(integer({ min: 0, max: 0 }), integer({ min: 200, max }));

const ROOMS = {
  "a phone": record({
    width: integer({ min: 320, max: 430 }),
    height: integer({ min: 640, max: 932 }),
    keyboard: keyboardHeight(336),
  }),
  "a tablet and a computer": record({
    width: integer({ min: 820, max: 1440 }),
    height: integer({ min: 620, max: 1180 }),
    keyboard: keyboardHeight(400),
  }),
};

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

  it.each([
    ["a phone", { width: 390, height: 844, keyboard: 336 }],
    ["a tablet on its side", { width: 1180, height: 820, keyboard: 400 }],
  ])(
    "keeps the field he types in on the screen with it on %s",
    async (_name, room) => {
      const asked = Array.from({ length: 5 }, () => ({
        body: "Which one do you want?",
        pick: "the first one",
        answered: false,
        held: false,
      }));
      await openPanel(asked, room);
      for (const index of [4, 0, 2]) {
        const field = element(`open-question-Q${index}-text`);
        act(() => field.focus());
        await raiseKeyboard(room.keyboard);
        const box = field.getBoundingClientRect();
        const list = scroller().getBoundingClientRect();
        expect(box.top - FOCUS_RING).toBeGreaterThanOrEqual(list.top);
        expect(box.bottom + FOCUS_RING).toBeLessThanOrEqual(list.bottom);
        for (const part of SEND_ROW) expectWhole(part, room);
      }
    },
    60_000,
  );
});
