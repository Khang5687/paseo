import {
  array,
  asyncProperty,
  assert as assertProperty,
  boolean,
  constant,
  constantFrom,
  integer,
  oneof,
  record,
  shuffledSubarray,
  tuple,
  type Arbitrary,
} from "fast-check";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { saveQuestionAnswer } from "@/questions/answer-store";
import { DOT_COLOR_NAMES, DOT_COLOR_SWATCHES, type DotColorName } from "@/styles/theme";
import {
  agentOf,
  anyWords,
  BOARD_HOST,
  clearBoard,
  isBare,
  mountBoard,
  nextFrame,
  openBeside,
  settledRect,
  showChats,
  TEXT_SIZE,
  type MountedBoard,
  type TestChat,
} from "./board-testing";
import { setBoardView, setQuestionUp, useBoardPlace } from "./place-store";
import { plainReplyText } from "./ready";

// What he sees and presses on the board, on any screen: the whole board, with real clicks.

/** A failure still shrinks for a while; its own report has to come before the test's limit. */
const RUNS = { numRuns: 25, interruptAfterTimeLimit: 45_000, markInterruptAsFailure: true };
const LIMIT = 60_000;

let board: MountedBoard;

beforeAll(async () => {
  board = await mountBoard({ window: { width: 390, height: 844 } });
});
afterAll(() => board.unmount());
afterEach(() => vi.restoreAllMocks());

const PHONE_UPRIGHT = record({
  width: integer({ min: 320, max: 440 }),
  height: integer({ min: 568, max: 956 }),
});
const PHONE_ON_ITS_SIDE = record({
  width: integer({ min: 640, max: 956 }),
  height: integer({ min: 340, max: 440 }),
});
const WIDE = record({
  width: integer({ min: 744, max: 1700 }),
  height: integer({ min: 744, max: 1100 }),
});
const PHONES = oneof(PHONE_UPRIGHT, PHONE_ON_ITS_SIDE);
const SCREENS = oneof(PHONES, WIDE);
const TEXT_SIZES = oneof(constantFrom(TEXT_SIZE, 10, 21), integer({ min: 10, max: 21 }));

const WAITING = record({
  title: anyWords(),
  questions: array(record({ title: anyWords(), body: anyWords(), pick: anyWords() }), {
    minLength: 1,
    maxLength: 3,
  }),
});

function waitingChats(minLength: number, maxLength: number): Arbitrary<TestChat[]> {
  return array(WAITING, { minLength, maxLength }).map((chats) =>
    chats.map((chat, index): TestChat => ({ ...chat, id: `asks-${index}`, state: "waiting" })),
  );
}

function query(testId: string, within: ParentNode = document): HTMLElement | null {
  return within.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

function find(testId: string): Promise<HTMLElement> {
  return vi.waitFor(() => {
    const part = query(testId);
    if (!part) throw new Error(`Nothing on the board is ${testId}`);
    return part;
  });
}

const keys = () =>
  [
    ...document.querySelectorAll<HTMLElement>("[data-testid='board-screen'] [role='button']"),
  ].filter((key) => key.checkVisibility({ opacityProperty: true }));

const isLive = (key: HTMLElement) => key.getAttribute("aria-disabled") !== "true";

/** Every Text of a key that shows words. */
const wordsOf = (key: HTMLElement) =>
  [...key.querySelectorAll<HTMLElement>("*")].filter(
    (part) => part.childElementCount === 0 && part.textContent?.trim() && part.checkVisibility(),
  );

function answer(chat: TestChat, index: number): void {
  saveQuestionAnswer({
    serverId: BOARD_HOST,
    agentId: agentOf(chat.id),
    questionId: `Q${index + 1}`,
    answer: { pick: true, text: "", files: [] },
  });
}

interface Screen {
  width: number;
  height: number;
}

const VIEWS = ["questions", "ready", "review", "settings", "chat beside"] as const;

async function openView(view: (typeof VIEWS)[number], waiting: TestChat): Promise<void> {
  if (view === "ready") setBoardView({ kind: "ready", filter: "all" });
  if (view === "review") setBoardView({ kind: "review" });
  if (view === "chat beside") openBeside(waiting);
  if (view === "settings") (await find("board-settings-key")).click();
}

const DONE: TestChat = { id: "done", title: "Done", state: "ready", said: "All in." };
const WORKS: TestChat = { id: "works", title: "Works", state: "working" };

function channels(color: string): [number, number, number, number] {
  const [red = 0, green = 0, blue = 0, alpha = 1] = (color.match(/[\d.]+/g) ?? []).map(Number);
  return [red, green, blue, alpha];
}

function brightness(color: string): number {
  const [red, green, blue] = channels(color).map((value) => {
    const share = value / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function backOf(part: HTMLElement): string {
  for (let at: HTMLElement | null = part; at; at = at.parentElement) {
    const { backgroundColor } = getComputedStyle(at);
    if (channels(backgroundColor)[3] === 1) return backgroundColor;
  }
  return "rgb(0, 0, 0)";
}

function contrast(part: HTMLElement): number {
  const [ink, back] = [brightness(getComputedStyle(part).color), brightness(backOf(part))];
  return (Math.max(ink, back) + 0.05) / (Math.min(ink, back) + 0.05);
}

async function checkKeyLooks(
  screen: Screen,
  waiting: TestChat[],
  view: (typeof VIEWS)[number],
  answered: boolean[],
): Promise<void> {
  clearBoard();
  showChats([...waiting, DONE, WORKS]);
  waiting.forEach((chat, index) => {
    if (answered[index]) answer(chat, 0);
  });
  await board.resize(screen);
  await openView(view, waiting[0]);
  await vi.waitFor(() => expect(keys().length).toBeGreaterThan(2));
  for (const key of keys()) {
    // A lamp is lit from behind and goes dark at zero; the window beside SEND says so in words.
    if (/^board-(count-|send-review)/.test(key.dataset.testid ?? "")) continue;
    for (const words of wordsOf(key)) {
      const said = `${key.dataset.testid}: ${words.textContent}`;
      // What words of this size need to be read: WCAG's floor.
      if (isLive(key)) expect(contrast(words), said).toBeGreaterThanOrEqual(4.5);
      else expect(contrast(words), said).toBeLessThan(4.5);
    }
  }
}

it(
  "rule: a key he can press never looks switched off, on any view of the board",
  async () => {
    await assertProperty(
      asyncProperty(
        SCREENS,
        waitingChats(1, 3),
        constantFrom(...VIEWS),
        array(boolean(), { minLength: 3, maxLength: 3 }),
        checkKeyLooks,
      ),
      RUNS,
    );
  },
  LIMIT,
);

type AskingColor = readonly [name: DotColorName, scheme: "light" | "dark"];

const ASKING_COLORS = DOT_COLOR_NAMES.flatMap((name): AskingColor[] => [
  [name, "light"],
  [name, "dark"],
]);

async function checkLitLetters(colors: AskingColor[], title: string): Promise<void> {
  clearBoard();
  await board.resize({ width: 390, height: 844 });
  for (const [name, scheme] of colors) {
    await board.setAskingColor(name, scheme);
    showChats([asking("asks-0", title)]);
    const words = wordsOf(await find("board-question-Q1-pick"));
    expect(words).not.toHaveLength(0);
    const color = DOT_COLOR_SWATCHES[name][scheme];
    const lit = [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16)).join(", ");
    for (const part of words) {
      expect(backOf(part)).toBe(`rgb(${lit})`);
      expect(contrast(part), `${name}, ${scheme}`).toBeGreaterThanOrEqual(4.5);
    }
  }
}

it(
  "rule: the letters on a lit key read on every colour he can give what asks him",
  async () => {
    // Several colours a run, so any seed comes by all of them.
    const colors = shuffledSubarray(ASKING_COLORS, { minLength: 4, maxLength: 6 });
    await assertProperty(asyncProperty(colors, anyWords(), checkLitLetters), {
      ...RUNS,
      numRuns: 12,
    });
    await board.setAskingColor("purple", "light");
  },
  LIMIT,
);

it("darkens the letters on a pink key", async () => {
  await checkLitLetters([["pink", "light"]], "Lock screen");
  await board.setAskingColor("purple", "light");
});

async function checkNextChatStays(
  screen: Screen,
  waiting: TestChat[],
  fewer: number,
): Promise<void> {
  const place = async () => {
    const { left, top, width } = await settledRect(await find("board-next-chat"));
    return { left: Math.round(left), top: Math.round(top), width: Math.round(width) };
  };
  clearBoard();
  showChats(waiting);
  // The first card keeps its size: he took its pick before.
  waiting[0].questions?.forEach((_, index) => answer(waiting[0], index));
  await board.resize(screen);
  const before = await place();
  showChats(waiting.slice(0, fewer));
  expect(await place()).toEqual(before);
  for (const chat of waiting) chat.questions?.forEach((_, index) => answer(chat, index));
  await find("board-all-answered");
  expect(await place()).toEqual(before);
}

it(
  "rule: Next chat stays where it is, however many chats wait and whether all have answers",
  async () => {
    await assertProperty(
      asyncProperty(
        PHONE_UPRIGHT,
        waitingChats(2, 12),
        integer({ min: 2, max: 12 }),
        checkNextChatStays,
      ),
      RUNS,
    );
  },
  LIMIT,
);

async function checkDockKeys(screen: Screen, textSize: number, waiting: TestChat[]): Promise<void> {
  clearBoard();
  await board.setTextSize(textSize);
  showChats(waiting);
  await board.resize(screen);
  const dock = await find("board-dock");
  for (const testId of ["board-question-Q1-pick", "board-question-Q1-set"]) {
    const key = query(testId, dock);
    // A question without a pick has no key for it.
    if (!key) continue;
    const { left, right, bottom } = await settledRect(key);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(screen.width);
    expect(bottom).toBeLessThanOrEqual(screen.height);
    expect(isBare(key)).toBe(true);
  }
  const box = query("board-question-Q1-text", dock);
  if (!box) throw new Error("No box for his own words");
  const { width, top } = await settledRect(box);
  expect(width).toBeGreaterThanOrEqual(90);
  // His question shows over the keys: the row of its tabs and a line or two of it at least.
  expect(top - dock.getBoundingClientRect().top).toBeGreaterThanOrEqual(90);
  expect(isBare(box)).toBe(true);
}

it(
  "rule: the answer keys are whole on the wide board and the question keeps room, whatever it says",
  async () => {
    await assertProperty(asyncProperty(WIDE, TEXT_SIZES, waitingChats(1, 2), checkDockKeys), RUNS);
  },
  LIMIT,
);

async function checkWorkingList(
  screen: Screen,
  titles: string[],
  waiting: TestChat[],
  pick: number,
): Promise<void> {
  clearBoard();
  const working = titles.map(
    (title, index): TestChat => ({ id: `works-${index}`, title, state: "working" }),
  );
  showChats([...waiting, ...working]);
  await board.resize(screen);
  (await find("board-count-working")).click();
  const { top } = await settledRect(await find("board-running"));
  const { height } = (await find("board-running")).getBoundingClientRect();
  // At the top, or as near as the page's end lets it come.
  expect(top).toBeGreaterThanOrEqual(0);
  expect(Math.min(top + 60, top + height)).toBeLessThanOrEqual(screen.height);

  const chat = working[pick % working.length];
  (await find(`board-running-${chat.id}`)).click();
  const { chatShown, chatOpen } = useBoardPlace.getState();
  expect(chatOpen).toBe(true);
  expect(chatShown?.workspaceId).toBe(chat.id);
}

it(
  "rule: every working chat opens from its row, and the Working lamp shows the list",
  async () => {
    await assertProperty(
      asyncProperty(
        PHONES,
        array(anyWords(), { minLength: 1, maxLength: 12 }),
        waitingChats(0, 2),
        integer({ min: 0, max: 11 }),
        checkWorkingList,
      ),
      RUNS,
    );
  },
  LIMIT,
);

async function checkRowMiddle(
  screen: Screen,
  textSize: number,
  project: string,
  row: string,
): Promise<void> {
  clearBoard();
  await board.setTextSize(textSize);
  showChats([
    { id: "asks-0", title: "First", state: "waiting", questions: [{}] },
    { id: "asks-1", title: "Second", project, state: "waiting", questions: [{}] },
    { ...WORKS, project },
  ]);
  await board.resize(screen);
  const key = await find(row);
  key.scrollIntoView({ block: "center" });
  const { left, width, top, height } = await settledRect(key);
  // The lower line, where the project's own key is.
  const at = document.elementFromPoint(left + width / 2, top + height * 0.7);
  expect(key.contains(at)).toBe(true);
}

it(
  "rule: a tap on the middle of a chat's row opens the chat, however long its project's name is",
  async () => {
    await assertProperty(
      asyncProperty(
        PHONES,
        TEXT_SIZES,
        anyWords(),
        constantFrom("board-next-asks-1", "board-running-works"),
        checkRowMiddle,
      ),
      RUNS,
    );
  },
  LIMIT,
);

/** A box he cannot scroll that the browser had to move to show the key: for him it is cut there. */
function movedClip(key: HTMLElement): Element | null {
  for (let box = key.parentElement; box; box = box.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(box);
    if (overflowX === "hidden" && box.scrollLeft !== 0) return box;
    if (overflowY === "hidden" && box.scrollTop !== 0) return box;
  }
  return null;
}

/** No key leaves the screen, lies under something or loses a part of its own words. */
async function checkKeysWhole(screen: Screen): Promise<void> {
  await settledRect(await find("board-screen"));
  const counts = document.querySelectorAll<HTMLElement>(
    "[role='tab'][data-testid^='board-count-']",
  );
  for (const key of [...keys(), ...counts]) {
    const { left, right } = key.getBoundingClientRect();
    expect(left, key.dataset.testid).toBeGreaterThanOrEqual(0);
    expect(right, key.dataset.testid).toBeLessThanOrEqual(screen.width);
    // The names of chats and projects may end in dots; the board's own words may not.
    if (/next-asks|running-works|project|chat-row|ready-reply/.test(key.dataset.testid ?? "")) {
      continue;
    }
    for (const words of wordsOf(key)) {
      const said = `${key.dataset.testid}: ${words.textContent}`;
      expect(Number.parseFloat(getComputedStyle(words).fontSize), said).toBeGreaterThanOrEqual(9);
      const range = document.createRange();
      range.selectNodeContents(words);
      const all = range.getBoundingClientRect();
      // Neither cut by their own box nor over the edge of the key.
      expect(all.width, said).toBeLessThanOrEqual(words.getBoundingClientRect().width + 0.1);
      expect(all.left, said).toBeGreaterThanOrEqual(left);
      expect(all.right, said).toBeLessThanOrEqual(right);
    }
    // A finger goes through a key that is off, so what is over it cannot be asked.
    if (!isLive(key)) continue;
    key.scrollIntoView({ block: "center" });
    expect(isBare(key), `${key.dataset.testid} is under something`).toBe(true);
    expect(movedClip(key), `${key.dataset.testid} is over the edge of its panel`).toBeNull();
  }
}

async function checkTextSize(screen: Screen, textSize: number, waiting: TestChat[]): Promise<void> {
  const titleSize = async () =>
    Number.parseFloat(getComputedStyle(await find("board-question-Q1-text")).fontSize);
  clearBoard();
  await board.setTextSize(TEXT_SIZE);
  showChats([...waiting, DONE, WORKS]);
  await board.resize(screen);
  const usual = await titleSize();
  await board.setTextSize(textSize);
  showChats([...waiting, DONE, WORKS]);
  // Sizes are rounded to half a pixel.
  expect(Math.abs((await titleSize()) - (usual * textSize) / TEXT_SIZE)).toBeLessThan(0.6);
  await checkKeysWhole(screen);
}

it(
  "rule: the board's words follow Interface size, and no key leaves the screen or loses its name",
  async () => {
    await assertProperty(
      asyncProperty(SCREENS, integer({ min: 10, max: 21 }), waitingChats(1, 3), checkTextSize),
      RUNS,
    );
  },
  LIMIT,
);

/** Where the words have the least room, and where another layout starts. */
const TIGHT_SCREENS: Screen[] = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 640, height: 340 },
  { width: 744, height: 744 },
  { width: 1180, height: 820 },
];

it.each(
  TIGHT_SCREENS.flatMap(({ width, height }) =>
    [10, TEXT_SIZE, 21].map((textSize) => ({ width, height, textSize })),
  ),
)(
  "keeps every key and its name whole at $width x $height, Interface size $textSize",
  async ({ textSize, ...screen }) => {
    const waiting = [asking("asks-0", "Lock screen"), asking("asks-1", "Login page")];
    await checkTextSize(screen, textSize, waiting);
    // SEND has longer words while it sends, beside a window that counts.
    const { waits } = holdMessages();
    answer(waiting[1], 0);
    const send = await find("board-send");
    await vi.waitFor(() => expect(isLive(send)).toBe(true));
    await checkKeysWhole(screen);
    send.click();
    await vi.waitFor(() => expect(waits).toHaveLength(1));
    await checkKeysWhole(screen);
    waits[0].resolve();
    await vi.waitFor(() => expect(send.textContent).not.toBe("Sending..."));
  },
);

/** SEND in the list, and the one in the wide board's answer box once nothing else waits there. */
const SENDS = oneof(
  tuple(constant("board-send"), SCREENS, waitingChats(1, 3)),
  tuple(constant("board-dock-send"), WIDE, waitingChats(1, 1)),
);

interface Wait {
  resolve: () => void;
  reject: (error: Error) => void;
}

/** The host takes every message and says nothing about it until the test does. */
function holdMessages() {
  const client = getHostRuntimeStore().getClient(BOARD_HOST);
  if (!client) throw new Error("The host is not online");
  vi.restoreAllMocks();
  const waits: Wait[] = [];
  const send = vi
    .spyOn(client, "sendAgentMessage")
    .mockImplementation(
      () =>
        new Promise<object>((resolve, reject) =>
          waits.push({ resolve: () => resolve({}), reject }),
        ),
    );
  return { send, waits };
}

async function checkSending(
  [sendKey, screen, waiting]: [string, Screen, TestChat[]],
  arrives: boolean,
): Promise<void> {
  clearBoard();
  const { send, waits } = holdMessages();
  showChats(waiting);
  waiting[0].questions?.forEach((_, index) => answer(waiting[0], index));
  await board.resize(screen);
  const key = await find(sendKey);
  await vi.waitFor(() => expect(isLive(key)).toBe(true));
  const usual = key.textContent;
  key.click();
  await vi.waitFor(() => expect(waits).toHaveLength(1));
  expect(key.textContent).toBe("Sending...");
  expect(isLive(key)).toBe(false);
  key.click();
  expect(send).toHaveBeenCalledTimes(1);

  for (const wait of waits) {
    if (arrives) wait.resolve();
    else wait.reject(new Error("The host is gone"));
  }
  // The box beside the chat goes with the chat that has its answers.
  await vi.waitFor(() => expect(key.isConnected ? key.textContent : usual).toBe(usual));
}

it(
  "rule: SEND says it is sending, and takes no second press, until the chats have his answers",
  async () => {
    await assertProperty(asyncProperty(SENDS, boolean(), checkSending), RUNS);
  },
  LIMIT,
);

const LONG_REPLY = `${"Some words about it. ".repeat(150)}The end.`;

async function checkShowMore(screen: Screen, textSize: number, words: string): Promise<void> {
  // A reply of no words has a line of the board's own.
  const said = words.trim() || "ok";
  clearBoard();
  await board.setTextSize(textSize);
  showChats([{ ...DONE, said }]);
  await board.resize(screen);
  setBoardView({ kind: "ready", filter: "all" });
  await settledRect(await find("board-ready-text-done"));
  const text = await find("board-ready-text-done");
  const shown = (await settledRect(text.parentElement ?? text)).height;
  const reply = await find("board-ready-reply-done");
  const more = reply.textContent?.endsWith("Show more") ?? false;
  expect(more).toBe(text.getBoundingClientRect().height > shown + 1);
  reply.click();
  if (!more) {
    await nextFrame();
    expect((await find("board-ready-reply-done")).textContent).not.toContain("Show less");
    return;
  }
  await vi.waitFor(() =>
    expect(query("board-ready-reply-done")?.textContent).toContain("Show less"),
  );
  const whole = await find("board-ready-text-done");
  expect((await settledRect(whole)).height).toBeGreaterThan(shown + 1);
  expect(whole.textContent).toBe(plainReplyText(said));
}

it(
  "rule: Show more is there only when a reply has more, and shows it whole",
  async () => {
    const words = oneof(
      { arbitrary: anyWords(), weight: 4 },
      { arbitrary: constant(LONG_REPLY), weight: 1 },
    );
    await assertProperty(asyncProperty(SCREENS, TEXT_SIZES, words, checkShowMore), RUNS);
  },
  LIMIT,
);

const MARKS = /\*\*|__|~~|`|##|\]\(/;

/** Markdown as agents write it, and the words he should read. */
type Written = readonly [string, string];

const MARKDOWN: Arbitrary<Written> = oneof(
  constantFrom<Written[]>(
    ["**A. Straight to the last chat.**", "A. Straight to the last chat."],
    ["## Part 1", "Part 1"],
    ["Run `npm test` first", "Run npm test first"],
    ["See [the notes](https://example.com/a_b)", "See the notes"],
    ["*Chọn* cách __này__ 🎹", "Chọn cách này 🎹"],
    ["1. ~~old~~ new", "old new"],
  ),
  integer({ min: 1, max: 60 }).map(
    (count): Written => [`**${"long ".repeat(count)}word**`, "word"],
  ),
);

/** Every place that names a question, on the screens that have it. */
const PLACES = oneof(
  tuple(constant("the board"), SCREENS),
  tuple(constant("the review"), SCREENS),
  tuple(constant("the bar under its chat"), PHONE_UPRIGHT),
  tuple(constant("the box beside its chat"), WIDE),
);

/** The part of the board that names the question there. */
async function openPlace(place: string, chat: TestChat): Promise<HTMLElement> {
  if (place === "the review") {
    setBoardView({ kind: "review" });
    return find("board-review-Q1");
  }
  if (place === "the bar under its chat") {
    openBeside(chat);
    setQuestionUp(false);
    return find("board-chat-question-bar");
  }
  (await find("board-dock-read-chat")).click();
  return find("board-dock-read");
}

async function checkPlainWords(
  [place, screen]: [string, Screen],
  title: Written,
  body: Written,
  pick: Written,
  answered: boolean,
): Promise<void> {
  clearBoard();
  const chat: TestChat = {
    id: "asks",
    title: "Asks",
    state: "waiting",
    questions: [{ title: title[0], body: body[0], pick: pick[0] }],
  };
  showChats([chat]);
  await board.resize(screen);
  await find("board-question-Q1");
  if (answered) {
    answer(chat, 0);
    await find("board-question-Q1-answered");
  }
  if (place === "the board") {
    const text = (await find("board-screen")).textContent ?? "";
    expect(text).toContain(title[1]);
    expect(text).toContain(pick[1]);
    if (!answered) expect(text).toContain(body[1]);
  } else if (place === "the review" || !answered) {
    if (place === "the review") answer(chat, 0);
    expect((await openPlace(place, chat)).textContent).toContain(title[1]);
  }
  const shown = await find("board-screen");
  expect(shown.textContent).not.toMatch(MARKS);
  for (const part of shown.querySelectorAll("[aria-label]")) {
    expect(part.getAttribute("aria-label")).not.toMatch(MARKS);
  }
}

it(
  "rule: a question and its pick read as words on the board, never as Markdown marks",
  async () => {
    await assertProperty(
      asyncProperty(PLACES, MARKDOWN, MARKDOWN, MARKDOWN, boolean(), checkPlainWords),
      RUNS,
    );
  },
  LIMIT,
);

// Each bug as it was found, on the device it was found on.

const LONG_BODY = "Two columns as now, or one column with the list on top. ".repeat(20);
const PHONE = { width: 390, height: 844 };
const IPAD_UPRIGHT = { width: 820, height: 1180 };

function asking(id: string, title: string, project = "paseo"): TestChat {
  return { id, title, project, state: "waiting", questions: [{ title: "Which way?" }] };
}

it("draws Settings and Close on a phone as keys he can press", async () => {
  await checkKeyLooks(PHONE, [asking("asks-0", "Lock screen")], "ready", [false, false, false]);
});

it("keeps Next chat in place on a phone when the last answer is in", async () => {
  await checkNextChatStays(
    PHONE,
    Array.from({ length: 11 }, (_, index) => asking(`asks-${index}`, `Chat ${index}`)),
    2,
  );
});

it("shows the answer keys whole on an iPad held upright, under a long question", async () => {
  const chat = asking("asks-0", "Lock screen");
  await checkDockKeys(IPAD_UPRIGHT, TEXT_SIZE, [
    { ...chat, questions: [{ title: "Which way?", body: LONG_BODY, pick: "The first one" }] },
  ]);
});

it("opens a working chat from Running now on a phone", async () => {
  await checkWorkingList(
    PHONE,
    ["Night build", "Login page"],
    [asking("asks-0", "Lock screen")],
    1,
  );
});

it("opens the chat when he taps the middle of a Next up row with a long project name", async () => {
  await checkRowMiddle(PHONE, TEXT_SIZE, "a-very-long-project-name", "board-next-asks-1");
});

it("shows larger words on the board at Interface size 20", async () => {
  await checkTextSize(PHONE, 20, [asking("asks-0", "Lock screen")]);
});

it("shows no empty details line in an ask for an OK that has none", async () => {
  clearBoard();
  const ask = {
    id: "ok",
    provider: "claude",
    name: "Write",
    kind: "tool" as const,
    title: "Write?",
  };
  showChats([{ id: "asks-0", title: "Lock screen", state: "waiting", permissions: [ask] }]);
  await board.resize(IPAD_UPRIGHT);
  const box = await find("board-permission");
  expect(box.textContent).toContain("Write?");
  expect(box.textContent).not.toContain("No additional details");
});

it("writes Sending on SEND while his answers go out", async () => {
  await checkSending(["board-send", PHONE, [asking("asks-0", "Lock screen")]], true);
});

it("writes Sending on SEND in the wide board's answer box too", async () => {
  await checkSending(["board-dock-send", IPAD_UPRIGHT, [asking("asks-0", "Lock screen")]], true);
});

it("shows no Show more under a reply of one line", async () => {
  await checkShowMore(PHONE, TEXT_SIZE, "Done, all green.");
});

it("shows a reply of 3,000 letters to its last word", async () => {
  await checkShowMore(PHONE, TEXT_SIZE, LONG_REPLY);
});

it("shows a question written in Markdown as words", async () => {
  const words = "A. Straight to the last chat.";
  const written = ["## Part 1\n\n- **A. Straight to the last chat.**", words] as const;
  await checkPlainWords(
    ["the board", PHONE],
    [`**${words}**`, words],
    written,
    ["**A**", "A"],
    false,
  );
});

it.each([
  ["the review", PHONE],
  ["the bar under its chat", PHONE],
  ["the box beside its chat", IPAD_UPRIGHT],
] as [string, Screen][])(
  "names a question written in Markdown in words in %s",
  async (...place) => {
    await checkPlainWords(
      place,
      ["**Which way?**", "Which way?"],
      ["Text", "Text"],
      ["`A`", "A"],
      false,
    );
  },
);
