import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  nat,
  tuple,
} from "fast-check";
import { act, type ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import { queryClient } from "@/data/query-client";
import type { Note } from "@/notes/model";
import { NotesScreen } from "@/notes/screen/notes-screen";
import { useNotesStore } from "@/notes/store";
import { SchedulesScreen } from "@/screens/schedules-screen";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { seedHosts, setHostReached } from "@/test/seed-hosts";
import { AWAY_AFTER_MS } from "./host-reach";

const AT = "2026-12-20T00:00:00.000Z";

const note = (serverId: string): Note => ({
  id: `note-${serverId}`,
  text: `Remember ${serverId}`,
  quote: "",
  anchor: { kind: "terminal", terminalId: "t" },
  createdAt: AT,
  updatedAt: AT,
});

const schedule = (serverId: string): ScheduleSummary => ({
  id: `schedule-${serverId}`,
  name: `Remember ${serverId}`,
  prompt: "Run it",
  cadence: { type: "every", everyMs: 60_000 },
  target: { type: "new-agent", config: { provider: "codex", cwd: "/repo" } },
  status: "active",
  createdAt: AT,
  updatedAt: AT,
  nextRunAt: "2027-12-21T00:00:00.000Z",
  lastRunAt: null,
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
});

/** What each computer holds now, and how long it takes to say so. */
const held = new Map<string, number>();
const ANSWER_MS = 15;
const answerTime = () => new Promise<void>((resolve) => setTimeout(resolve, ANSWER_MS));
/** Lets time pass on the test's own clock, so a slow machine cannot make a short drop a long one. */
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** The pages that list what every computer holds. */
const PAGES = {
  Notes: {
    screen: <NotesScreen />,
    none: "No notes yet",
    missing: "Notes there may be missing here.",
    client: (serverId: string) => ({
      observeNotes: () => ({
        subscribe: (listener: { snapshot: (payload: unknown) => void }) => {
          const notes = held.get(serverId) ? [note(serverId)] : [];
          setTimeout(() => act(() => listener.snapshot({ notes })), ANSWER_MS);
          return () => {};
        },
        release: async () => {},
      }),
    }),
  },
  Schedules: {
    screen: <SchedulesScreen />,
    none: "No active schedules",
    missing: "Schedules there may be missing here.",
    client: (serverId: string) => ({
      scheduleList: async () => {
        const schedules = held.get(serverId) ? [schedule(serverId)] : [];
        await answerTime();
        return { requestId: "r", error: null, schedules };
      },
    }),
  },
} as const satisfies Record<
  string,
  { screen: ReactElement; none: string; missing: string; client: unknown }
>;
type Page = keyof typeof PAGES;

const HERE = ["has none", "has one"] as const;
const AWAY = ["gave up", "tries again"] as const;
type Computer = (typeof HERE | typeof AWAY)[number] | "first try";
const isHere = (computer: Computer) => HERE.some((state) => state === computer);
const isAway = (computer: Computer) => AWAY.some((state) => state === computer);

/** Each case has its own computers: the app keeps what one answered for as long as it is open. */
let cases = 0;
const srv = (index: number) => `srv-${cases}-${index}`;

function reach(computer: Computer, index: number): void {
  if (computer === "has none" || computer === "has one") {
    held.set(srv(index), computer === "has one" ? 1 : 0);
    setHostReached(srv(index), "online");
  } else setHostReached(srv(index), computer);
}

beforeEach(async () => {
  await page.viewport(390, 844);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  unmountFromApp();
  vi.useRealTimers();
  seedHosts([]);
  useNotesStore.setState({ hosts: {} });
});

const words = () => document.body.textContent ?? "";

/** One page, what its computers do, and what he should read there. */
class OpenPage {
  /** Per computer: whether it had one when it last answered; undefined before that. */
  private readonly answers: (boolean | undefined)[] = [];

  private constructor(
    private readonly shown: Page,
    private readonly computers: Computer[],
  ) {}

  static async open(shown: Page, computers: readonly Computer[]): Promise<OpenPage> {
    unmountFromApp();
    useNotesStore.setState({ hosts: {} });
    held.clear();
    cases += 1;
    seedHosts(
      computers.map((_, index) => ({
        serverId: srv(index),
        label: `computer-${index}`,
        online: { client: PAGES[shown].client(srv(index)) as never, features: { notes: true } },
      })),
    );
    computers.forEach(reach);
    await mountInApp(PAGES[shown].screen, { queryClient });
    const opened = new OpenPage(shown, [...computers]);
    opened.saysSomething();
    // They were here a moment ago, so a page he opens now does not name them yet.
    await pass(AWAY_AFTER_MS);
    await opened.settle();
    return opened;
  }

  private line(): string | null {
    return find(`${this.shown.toLowerCase()}-away`)?.textContent ?? null;
  }

  /** The page is never blank: something, nothing, who is away, or that it loads. */
  private saysSomething(): void {
    const { none } = PAGES[this.shown];
    const spins = document.querySelector('[role="progressbar"]') !== null;
    expect(
      spins || words().includes(none) || words().includes("Remember") || this.line(),
    ).toBeTruthy();
  }

  private async settle(): Promise<void> {
    // The page draws an answer one task after it arrives.
    await pass(ANSWER_MS + 10);
    expect(queryClient.isFetching()).toBe(0);
    this.computers.forEach((computer, index) => {
      if (isHere(computer)) this.answers[index] = computer === "has one";
    });
  }

  async change(index: number, next: Computer): Promise<void> {
    const before = this.computers[index];
    // A computer is asked again when it is back.
    if (isHere(before) && isHere(next)) return;
    const line = this.line();
    this.computers[index] = next;
    reach(next, index);
    this.saysSomething();
    if (isHere(before) && isAway(next)) {
      // A short drop, as on each return to the app, changes nothing he reads.
      await pass(AWAY_AFTER_MS - 1);
      expect(this.line()).toBe(line);
      this.check(this.computers.map((computer, at) => (at === index ? before : computer)));
      await pass(1);
    }
    this.saysSomething();
    await this.settle();
  }

  check(computers: readonly Computer[] = this.computers): void {
    const { none, missing } = PAGES[this.shown];
    const away = computers.flatMap((computer, index) =>
      isAway(computer) ? [`computer-${index}`] : [],
    );
    const hasAny = this.answers.includes(true);
    // A computer on its first try: Notes waits for it, Schedules names it once another answered.
    const namesFirstTry =
      this.shown === "Schedules" && this.answers.some((answer) => answer !== undefined);
    const isLoading = computers.includes("first try") && !hasAny && !namesFirstTry;
    computers.forEach((computer, index) => {
      expect(words().includes(`computer-${index}: Still connecting`)).toBe(
        namesFirstTry && computer === "first try",
      );
    });
    const line = away.length > 0 && !isLoading;
    expect(this.line()).toBe(line ? `Not connected: ${away.join(", ")}. ${missing}` : null);
    expect(words().includes(none)).toBe(!hasAny && !isLoading && away.length === 0);
    // What a computer sent stays while it is away.
    computers.forEach((_, index) => {
      expect(words().includes(`Remember ${srv(index)}`)).toBe(this.answers[index] === true);
    });
  }
}

it("rule: a page of every computer says there is nothing only when each one said so or it names the ones that did not, and is never blank", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom(...(Object.keys(PAGES) as Page[])),
      array(constantFrom<Computer>(...HERE, ...AWAY, "first try"), { minLength: 1, maxLength: 4 }),
      array(tuple(nat(), constantFrom<Computer>(...HERE, ...AWAY)), { maxLength: 4 }),
      async (shown, computers, changes) => {
        const opened = await OpenPage.open(shown, computers);
        opened.check();
        for (const [at, next] of changes) {
          await opened.change(at % computers.length, next);
          opened.check();
        }
      },
    ),
    { numRuns: 60, interruptAfterTimeLimit: 45_000, markInterruptAsFailure: true },
  );
}, 60_000);
