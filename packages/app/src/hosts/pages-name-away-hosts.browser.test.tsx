import { array, assert as assertProperty, asyncProperty, constantFrom } from "fast-check";
import { act, type ReactElement } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import type { Note } from "@/notes/model";
import { NotesScreen } from "@/notes/screen/notes-screen";
import { useNotesStore } from "@/notes/store";
import { SchedulesScreen } from "@/screens/schedules-screen";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { seedHosts, type SeededHost } from "@/test/seed-hosts";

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

/** The pages that list what every computer holds. */
const PAGES = {
  Notes: {
    screen: <NotesScreen />,
    none: "No notes yet",
    missing: "Notes there may be missing here.",
    client: (serverId: string, count: number) => ({
      observeNotes: () => ({
        subscribe: (listener: { snapshot: (payload: unknown) => void }) => {
          listener.snapshot({ notes: count > 0 ? [note(serverId)] : [] });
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
    client: (serverId: string, count: number) => ({
      scheduleList: async () => ({
        requestId: "r",
        error: null,
        schedules: count > 0 ? [schedule(serverId)] : [],
      }),
    }),
  },
} as const satisfies Record<
  string,
  { screen: ReactElement; none: string; missing: string; client: unknown }
>;
type Page = keyof typeof PAGES;

const COMPUTERS = ["has none", "has one", "gave up", "tries again", "first try"] as const;
type Computer = (typeof COMPUTERS)[number];
const isAway = (computer: Computer) => computer === "gave up" || computer === "tries again";

function toHost(shown: Page, computer: Computer, index: number): SeededHost {
  const host = { serverId: `srv-${index}`, label: `computer-${index}` };
  if (computer === "gave up" || computer === "tries again" || computer === "first try") {
    return { ...host, online: null, unreached: computer };
  }
  const client = PAGES[shown].client(host.serverId, computer === "has one" ? 1 : 0);
  return { ...host, online: { client: client as never, features: { notes: true } } };
}

beforeEach(() => page.viewport(390, 844));
afterEach(() => {
  unmountFromApp();
  seedHosts([]);
  useNotesStore.setState({ hosts: {} });
});

async function open(shown: Page, computers: readonly Computer[]): Promise<string> {
  unmountFromApp();
  useNotesStore.setState({ hosts: {} });
  seedHosts(computers.map((computer, index) => toHost(shown, computer, index)));
  const queryClient = await mountInApp(PAGES[shown].screen);
  await expect.poll(() => queryClient.isFetching()).toBe(0);
  // The page draws an answer one task after it arrives.
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  return document.body.textContent ?? "";
}

it("rule: a page of every computer says there is nothing only when none is away, and names the ones that are", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom(...(Object.keys(PAGES) as Page[])),
      array(constantFrom(...COMPUTERS), { minLength: 1, maxLength: 4 }),
      async (shown, computers) => {
        const text = await open(shown, computers);
        const { none, missing } = PAGES[shown];
        const away = computers.flatMap((computer, index) =>
          isAway(computer) ? [`computer-${index}`] : [],
        );
        const isOpening = computers.includes("first try");
        const hasAny = computers.includes("has one");
        const line = find(`${shown.toLowerCase()}-away`)?.textContent ?? null;
        // While a computer is on its first try and nothing is here yet, the page still loads.
        const isLoading = isOpening && !hasAny;
        if (away.length === 0) expect(line).toBeNull();
        else if (!isLoading) expect(line).toBe(`Not connected: ${away.join(", ")}. ${missing}`);
        if (hasAny || away.length > 0) expect(text).not.toContain(none);
        else if (!isOpening) expect(text).toContain(none);
        computers.forEach((computer, index) => {
          if (computer === "has one") expect(text).toContain(`Remember srv-${index}`);
        });
      },
    ),
    { numRuns: 60 },
  );
}, 60_000);
