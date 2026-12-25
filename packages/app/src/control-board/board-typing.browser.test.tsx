import {
  array,
  asyncProperty,
  assert as assertProperty,
  boolean,
  constantFrom,
  integer,
  nat,
  oneof,
  record,
} from "fast-check";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  anyWords,
  BOARD_HOST,
  clearBoard,
  isBare,
  mountBoard,
  openBeside,
  settledRect,
  showChats,
  type MountedBoard,
  type TestChat,
} from "./board-testing";
import { setBoardView } from "./place-store";
import { setReplying } from "./reply-store";

// Typing on the board with the keyboard up. A browser has no soft keyboard, so the test tells the
// board how much of the window it takes, as the keyboard does on a device.

let board: MountedBoard;

beforeAll(async () => {
  board = await mountBoard({ window: { width: 390, height: 844 } });
});
afterAll(() => board.unmount());

/** A phone upright and on its side, and an iPad. */
const SCREENS = oneof(
  record({ width: integer({ min: 320, max: 440 }), height: integer({ min: 568, max: 956 }) }),
  record({ width: integer({ min: 640, max: 956 }), height: integer({ min: 340, max: 440 }) }),
  record({ width: integer({ min: 744, max: 1366 }), height: integer({ min: 744, max: 1366 }) }),
);

const FORM = {
  id: "form",
  provider: "claude",
  name: "AskUserQuestion",
  kind: "question" as const,
  input: {
    questions: [
      {
        question: "Which icon?",
        header: "Icon",
        options: [],
        multiSelect: false,
      },
    ],
  },
};

const ASKS = record({
  id: constantFrom("asks"),
  title: anyWords(),
  state: constantFrom("waiting" as const),
  questions: array(record({ title: anyWords(), body: anyWords(), pick: anyWords() }), {
    minLength: 1,
    maxLength: 4,
  }),
  permissions: boolean().map((asksInForm) => (asksInForm ? [FORM] : [])),
});

const FINISHED = array(record({ title: anyWords(), said: anyWords() }), {
  minLength: 1,
  maxLength: 3,
}).map((chats) =>
  chats.map((chat, index): TestChat => ({ id: `done-${index}`, state: "ready", ...chat })),
);

/** A chat that waits on a command, which he can skip with a reason of his own. */
const RUNS: TestChat = {
  id: "runs",
  title: "Runs",
  state: "waiting",
  todos: [
    {
      id: "t1",
      text: "run C1",
      listedAt: "2026-12-01T09:00:00Z",
      commands: [{ label: "C1", code: "npm test", info: "bash", title: "runs the tests" }],
    },
  ],
};

const boxes = () =>
  [
    ...document.querySelectorAll<HTMLElement>("[data-testid='board-screen'] :is(input, textarea)"),
  ].filter((box) => box.checkVisibility());

function skipKey(): HTMLElement {
  const key = document.querySelector<HTMLElement>("[data-testid^='board-'][data-testid*='-skip']");
  if (!key) throw new Error("No key skips the command");
  return key;
}

it("rule: the box he types in shows whole over the keyboard, on any screen and whatever it answers", async () => {
  await assertProperty(
    asyncProperty(
      SCREENS,
      integer({ min: 35, max: 50 }),
      ASKS,
      FINISHED,
      constantFrom<"question" | "question beside its chat" | "reply" | "command">(
        "question",
        "question beside its chat",
        "reply",
        "command",
      ),
      array(nat(6), { minLength: 1, maxLength: 2 }),
      async (screen, share, asks, finished, answers, picks) => {
        clearBoard();
        board.setKeyboard(0);
        showChats([answers === "command" ? RUNS : asks, ...finished]);
        await board.resize(screen);
        if (answers === "reply") {
          for (const { id } of finished) setReplying(`${BOARD_HOST}:${id}`, true);
          setBoardView({ kind: "ready", filter: "all" });
        } else if (answers === "question beside its chat") {
          openBeside(asks);
        } else if (answers === "command") {
          (await vi.waitFor(skipKey)).click();
        }
        await vi.waitFor(() => expect(boxes().length).toBeGreaterThan(0));
        const keyboard = Math.round((screen.height * share) / 100);
        for (const pick of picks) {
          const box = boxes()[pick % boxes().length];
          await settledRect(box);
          // The browser would scroll by itself; a phone does not.
          box.focus({ preventScroll: true });
          board.setKeyboard(keyboard);
          const shown = await settledRect(box);
          expect(shown.bottom).toBeLessThanOrEqual(screen.height - keyboard);
          expect(isBare(box)).toBe(true);
        }
      },
    ),
    // A failure still shrinks for a while; its own report has to come before the test's limit.
    { numRuns: 25, interruptAfterTimeLimit: 45_000, markInterruptAsFailure: true },
  );
}, 60_000);

/** The reply box of a finished chat, on his iPhone with the keyboard up. */
it("shows the reply box over the keyboard on a phone", async () => {
  clearBoard();
  board.setKeyboard(0);
  await board.resize({ width: 390, height: 844 });
  showChats([
    { id: "first", title: "First", state: "ready", said: "Done. ".repeat(60) },
    { id: "last", title: "Last", state: "ready", said: "Done. ".repeat(60) },
  ]);
  setBoardView({ kind: "ready", filter: "all" });
  const replyKey = await vi.waitFor(() => {
    const key = document.querySelector<HTMLElement>("[data-testid='board-ready-reply-key-last']");
    if (!key) throw new Error("No Reply key");
    return key;
  });
  await settledRect(replyKey);
  replyKey.click();
  const box = await vi.waitFor(() => {
    const [found] = boxes();
    if (!found) throw new Error("No reply box");
    return found;
  });
  if (document.activeElement !== box) box.focus({ preventScroll: true });
  board.setKeyboard(336);
  expect((await settledRect(box)).bottom).toBeLessThanOrEqual(844 - 336);
  expect(isBare(box)).toBe(true);
});
