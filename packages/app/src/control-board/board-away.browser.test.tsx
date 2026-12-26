import {
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  oneof,
  record,
} from "fast-check";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { setHostReached } from "@/test/seed-hosts";
import {
  BOARD_HOST,
  clearBoard,
  mountBoard,
  settledRect,
  showChats,
  type MountedBoard,
  type TestChat,
} from "./board-testing";

const { HOLD_MS } = vi.hoisted(() => ({ HOLD_MS: 60 }));
vi.mock("@/hosts/host-reach", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hosts/host-reach")>()),
  AWAY_AFTER_MS: HOLD_MS,
}));

// What the board says while its computer is away, on any screen.

const RUNS = { numRuns: 25, interruptAfterTimeLimit: 45_000, markInterruptAsFailure: true };

let board: MountedBoard;

beforeAll(async () => {
  board = await mountBoard({ window: { width: 390, height: 844 } });
});
afterAll(() => board.unmount());

const SCREENS = oneof(
  constantFrom(
    { width: 390, height: 844 },
    { width: 844, height: 390 },
    { width: 820, height: 1180 },
    { width: 1180, height: 820 },
  ),
  record({ width: integer({ min: 320, max: 440 }), height: integer({ min: 568, max: 956 }) }),
  record({ width: integer({ min: 640, max: 956 }), height: integer({ min: 340, max: 440 }) }),
  record({ width: integer({ min: 744, max: 1700 }), height: integer({ min: 744, max: 1100 }) }),
);

const chats = (count: number): TestChat[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `asks-${index}`,
    title: `Chat ${index}`,
    state: "waiting",
    questions: [{ title: "Which one?", body: "Left or right?" }],
  }));

const all = (testId: string) => [
  ...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`),
];

const shown = (testId: string) =>
  vi.waitFor(() => {
    const part = all(testId)[0];
    if (!part) throw new Error(`Nothing on the board is ${testId}`);
    return part;
  });

/** Everything the board says, to the eye and to a screen reader. */
function said(): string {
  const screen = all("board-screen")[0];
  const labels = [...screen.querySelectorAll("[aria-label]")].map((part) =>
    part.getAttribute("aria-label"),
  );
  return [screen.textContent, ...labels].join("\n");
}

/** A box of the board with no row in it. */
const isIdle = (box: HTMLElement) => /\D0$/.test(box.textContent ?? "");

const isInWindow = (rect: DOMRect) =>
  rect.width > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight + 1;

it("rule: the board says a part of it is empty only while its computer is here, and names it in one line when it is away", async () => {
  await assertProperty(
    asyncProperty(
      SCREENS,
      integer({ min: 0, max: 3 }),
      constantFrom("online", "gave up", "tries again", "first try"),
      async (screen, count, reached) => {
        clearBoard();
        setHostReached(BOARD_HOST, "online");
        await board.resize(screen);
        showChats(chats(count));
        // A phone on its side has the least height for the question.
        const question = count > 0 && screen.height < 500 ? await shown("board-chat-asks-0") : null;
        const before = question ? (await settledRect(question)).top : 0;
        const away = reached === "gave up" || reached === "tries again";
        setHostReached(BOARD_HOST, reached);
        // A short drop, as on each return to the app, does not move the keys under his thumb.
        expect(all("board-away")).toEqual([]);
        if (away) await shown("board-away");
        const send = await settledRect(await shown("board-send"));
        // An empty part of the board: no chat works, and one that waits is not "next".
        const isKnown = reached === "online";
        const empty = [
          ...(count === 0 ? ["Nothing needs you"] : []),
          ...(all("board-next-up").length > 0 && count < 2 ? ["Nothing else waiting"] : []),
          ...(all("board-running").length > 0 ? ["Nothing running"] : []),
        ];
        const words = said();
        for (const none of ["Nothing needs you", "Nothing else waiting", "Nothing running"]) {
          expect(words.includes(none)).toBe(isKnown && empty.includes(none));
        }
        expect(words.includes("Loading your chats")).toBe(
          reached === "first try" && empty.length > 0,
        );
        // No box or sentence that only says none, while nobody knows.
        if (away)
          expect([...all("board-next-up"), ...all("board-running")].filter(isIdle)).toEqual([]);
        if (!isKnown) expect(words).not.toContain("0 working");
        const lines = all("board-away");
        expect(lines.map((line) => line.textContent)).toEqual(
          away ? [`Not connected: ${BOARD_HOST}. Chats there may be missing here.`] : [],
        );
        if (away) expect(isInWindow(lines[0].getBoundingClientRect())).toBe(true);
        expect(isInWindow(send)).toBe(true);
        if (question) {
          expect((await settledRect(question)).top - before).toBeLessThanOrEqual(26);
        }
      },
    ),
    RUNS,
  );
}, 60_000);

it("leaves the zero counts out of the wide head while its computer is away", async () => {
  clearBoard();
  setHostReached(BOARD_HOST, "online");
  await board.resize({ width: 1440, height: 900 });
  await vi.waitFor(() => expect(said()).toContain("0 working"));
  setHostReached(BOARD_HOST, "gave up");
  await shown("board-away");
  expect(said()).not.toContain("0 working");
});
