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
  nextFrame,
  openBeside,
  settledRect,
  showChats,
  type MountedBoard,
  type TestChat,
} from "./board-testing";
import { setBoardView } from "./place-store";
import { setReplying } from "./reply-store";

// Typing on the board with the keyboard up. A browser has no soft keyboard, so the test tells the
// board how much of the window it takes, as the keyboard does on a device: it comes up from the foot
// of the window, over the safe area that the board keeps free there.

const INSETS = { top: 47, right: 0, bottom: 34, left: 0 };

let board: MountedBoard;

beforeAll(async () => {
  board = await mountBoard({ window: { width: 390, height: 844 }, insets: INSETS });
});
afterAll(() => board.unmount());

/** Brings the keyboard up under the cursor; the browser would scroll by itself, a phone does not. */
function typeIn(box: HTMLElement, keyboard: number): void {
  box.focus({ preventScroll: true });
  board.setKeyboard(keyboard - INSETS.bottom);
}

async function expectOverKeyboard(box: HTMLElement, keyboard: number): Promise<void> {
  expect((await settledRect(box)).bottom).toBeLessThanOrEqual(window.innerHeight - keyboard);
  expect(isBare(box)).toBe(true);
}

/** A phone upright and on its side, and an iPad. */
const SCREENS = oneof(
  record({ width: integer({ min: 320, max: 440 }), height: integer({ min: 568, max: 956 }) }),
  record({ width: integer({ min: 640, max: 956 }), height: integer({ min: 340, max: 440 }) }),
  record({ width: integer({ min: 744, max: 1366 }), height: integer({ min: 744, max: 1366 }) }),
);

const ask = (question: string) => ({
  question,
  header: question.slice(0, 10),
  options: [],
  multiSelect: false,
});

const form = (...questions: string[]) => ({
  id: "form",
  provider: "claude",
  name: "AskUserQuestion",
  kind: "question" as const,
  input: { questions: questions.map(ask) },
});

const FORM = form("Which icon?");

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
const runs = (text: string): TestChat => ({
  id: "runs",
  title: "Runs",
  state: "waiting",
  todos: [
    {
      id: "t1",
      text,
      listedAt: "2026-12-01T09:00:00Z",
      commands: [{ label: "C1", code: "npm test", info: "bash", title: "runs the tests" }],
    },
  ],
});

const boxes = () =>
  [
    ...document.querySelectorAll<HTMLElement>("[data-testid='board-screen'] :is(input, textarea)"),
  ].filter((box) => box.checkVisibility());

function boardScreen(): HTMLElement {
  const screen = document.querySelector<HTMLElement>("[data-testid='board-screen']");
  if (!screen) throw new Error("The board is not up");
  return screen;
}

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
        showChats([answers === "command" ? runs("run C1") : asks, ...finished]);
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
          typeIn(box, keyboard);
          await expectOverKeyboard(box, keyboard);
        }
      },
    ),
    // A failure still shrinks for a while; its own report has to come before the test's limit.
    { numRuns: 25, interruptAfterTimeLimit: 45_000, markInterruptAsFailure: true },
  );
}, 60_000);

const LONG = "Some words about it. ".repeat(40);
const asking = (chat: Partial<TestChat>): TestChat => ({
  id: "asks",
  title: "Asks",
  state: "waiting",
  ...chat,
});
const QUESTION = asking({ questions: [{ title: "First?", body: LONG, pick: LONG }] });
const FORMS = asking({ permissions: [form(LONG.repeat(3), "Which colour?")] });
const BOTH = asking({ ...QUESTION, permissions: [form("Icon?", "Colour?", "Size?")] });
const LONG_RUN = runs(LONG);

const KINDS: Record<string, { chats: TestChat[]; open?: () => void }> = {
  "a question": { chats: [QUESTION] },
  "a question beside its chat": { chats: [QUESTION], open: () => openBeside(QUESTION) },
  "a form": { chats: [FORMS] },
  "a form beside its chat": { chats: [FORMS], open: () => openBeside(FORMS) },
  "a form and a question": { chats: [BOTH] },
  "a form and a question beside their chat": { chats: [BOTH], open: () => openBeside(BOTH) },
  "a reason to skip a command": { chats: [LONG_RUN] },
  "a reason to skip a command beside its chat": {
    chats: [LONG_RUN],
    open: () => openBeside(LONG_RUN),
  },
  "a reply": {
    chats: ["one", "two", "three"].map((id) => ({ id, title: id, state: "ready", said: LONG })),
    open: () => {
      for (const id of ["one", "two", "three"]) setReplying(`${BOARD_HOST}:${id}`, true);
      setBoardView({ kind: "ready", filter: "all" });
    },
  },
};
const WINDOWS = [
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
];

function typeLines(box: HTMLTextAreaElement): void {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setValue?.call(box, "one\ntwo\nthree\nfour");
  box.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Goes from box to box and back with the keyboard up, and types four lines where they fit. */
it.each(
  WINDOWS.flatMap((window) =>
    Object.keys(KINDS).map((kind) => ({ kind, window, name: `${window.width}x${window.height}` })),
  ),
)(
  "shows every box of $kind over the keyboard at $name",
  async ({ kind, window }) => {
    const { chats, open } = KINDS[kind];
    clearBoard();
    board.setKeyboard(0);
    showChats(chats);
    await board.resize(window);
    open?.();
    // The chat beside its question is another layout, with a Skip key of its own.
    await settledRect(await vi.waitFor(boardScreen));
    if (chats[0].todos) (await vi.waitFor(skipKey)).click();
    await vi.waitFor(() => expect(boxes().length).toBeGreaterThan(0));
    const keyboard = Math.round(window.height * 0.42);
    const there = boxes().map((_, index) => index);
    for (const index of [...there, ...there.toReversed()]) {
      const box = boxes()[index];
      typeIn(box, keyboard);
      await expectOverKeyboard(box, keyboard);
      if (!(box instanceof HTMLTextAreaElement)) continue;
      typeLines(box);
      await expectOverKeyboard(box, keyboard);
    }
  },
  20_000,
);

/** The reply box of a finished chat, on his iPhone with the keyboard up. */
it("shows the reply box over the keyboard on a phone", async () => {
  clearBoard();
  board.setKeyboard(0);
  await board.resize({ width: 390, height: 844 });
  const finished = (said: string): TestChat[] => [
    { id: "first", title: "First", state: "ready", said },
    { id: "last", title: "Last", state: "ready", said },
    // Under it, so the page could scroll its box to the top.
    ...["a", "b", "c", "d"].map((id): TestChat => ({ id, title: id, state: "ready", said: LONG })),
  ];
  showChats(finished("Yes."));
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
  typeIn(box, 336);
  await expectOverKeyboard(box, 336);
  // There is room for the whole row, so he also sees which chat he replies to.
  const row = document.querySelector("[data-testid='board-ready-last']");
  if (!row) throw new Error("No row");
  expect(row.getBoundingClientRect().top).toBeGreaterThanOrEqual(INSETS.top);

  // The words over the box come in, and push it down.
  showChats(finished("Done. ".repeat(60)));
  await vi.waitFor(() => expect(row.textContent).toContain("Done. Done."));
  await expectOverKeyboard(box, 336);
});

it("shows the reply box over the keyboard when he opens READY far down the page and types at once", async () => {
  clearBoard();
  board.setKeyboard(0);
  await board.resize({ width: 390, height: 844 });
  const finished = ["one", "two", "three", "four"].map(
    (id): TestChat => ({ id, title: id, state: "ready", said: LONG }),
  );
  showChats([QUESTION, ...finished]);
  const readyKey = await vi.waitFor(() => {
    const key = document.querySelector<HTMLElement>("[data-testid='board-count-ready']");
    if (!key) throw new Error("No READY key");
    return key;
  });
  await settledRect(readyKey);
  readyKey.scrollIntoView({ block: "end" });
  await settledRect(readyKey);
  for (const { id } of finished) setReplying(`${BOARD_HOST}:${id}`, true);

  readyKey.click();
  const box = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-testid='board-ready-reply-text-one']");
    if (!found) throw new Error("No reply box");
    return found;
  });
  // The page is at its top at once: a glide still on its way would take it from the box.
  for (let frame = 0; frame < 4; frame += 1) await nextFrame();
  const { top } = box.getBoundingClientRect();
  expect((await settledRect(box)).top).toBe(top);

  typeIn(box, 336);
  await expectOverKeyboard(box, 336);
});
