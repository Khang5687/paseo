import {
  array,
  asyncProperty,
  assert,
  constantFrom,
  integer,
  oneof,
  record,
  constant,
} from "fast-check";
import { expect, it } from "vitest";
import type { VisitPlace } from "@/navigation/visit-history/model";
import { createReopenPage, pageToReopen, REOPEN_WITHIN_MS } from "./model";

const CHAT: VisitPlace = { kind: "chat", serverId: "s1", workspaceId: "w1" };
const PROJECT: VisitPlace = { kind: "project", viewKey: "p1" };
const NEEDS_YOU: VisitPlace = { kind: "needs-you" };
const BOARD: VisitPlace = { kind: "board" };
const MINUTE = 60_000;

/** One phone: its storage outlives the app, which starts and is killed as often as you like. */
function createPhone() {
  let saved: string | null = null;
  const storage = {
    read: async () => saved,
    write: async (value: string) => {
      saved = value;
    },
    clear: async () => {
      saved = null;
    },
  };
  return {
    storage,
    setSaved: (value: string) => {
      saved = value;
    },
    async start(now: number) {
      const app = createReopenPage(storage);
      await app.read();
      return { app, page: pageToReopen(app.store.getState(), now) };
    },
  };
}

const step = oneof(
  record({ kind: constant("open" as const), place: constantFrom(CHAT, PROJECT, NEEDS_YOU, BOARD) }),
  record({ kind: constant("other page" as const) }),
  record({ kind: constant("leave" as const), minutes: integer({ min: 0, max: 70 }) }),
  record({ kind: constant("kill" as const), minutes: integer({ min: 0, max: 70 }) }),
);

it("rule: a start opens the page he left at most 30 minutes ago, and nothing else", async () => {
  await assert(
    asyncProperty(array(step, { maxLength: 25 }), async (steps) => {
      const phone = createPhone();
      let now = 1_000_000;
      let { app } = await phone.start(now);
      let current: VisitPlace | null = null;
      // Where the app was when it last went out of sight, unless he opened something since.
      let left: { place: VisitPlace | null; at: number } | null = null;
      for (const each of steps) {
        if (each.kind === "open") {
          current = each.place;
          left = null;
          app.forget();
        } else if (each.kind === "other page") {
          current = null;
        } else if (each.kind === "leave") {
          left = { place: current, at: now };
          app.leave(current, now);
          now += each.minutes * MINUTE;
        } else {
          now += each.minutes * MINUTE;
          const started = await phone.start(now);
          app = started.app;
          const kind = left && now - left.at < REOPEN_WITHIN_MS ? left.place?.kind : undefined;
          expect(started.page).toBe(kind === "needs-you" || kind === "board" ? kind : null);
          // The start puts something on screen, which uses it up.
          current = started.page ? { kind: started.page } : CHAT;
          left = null;
          app.forget();
        }
      }
    }),
  );
});

it("opens Needs you after 29 minutes and the last chat after 30", async () => {
  const phone = createPhone();
  const { app } = await phone.start(0);
  app.leave(NEEDS_YOU, 0);
  expect((await phone.start(29 * MINUTE)).page).toBe("needs-you");
  app.leave(NEEDS_YOU, 0);
  expect((await phone.start(30 * MINUTE)).page).toBeNull();
});

it("uses the page up when a link opens a chat before storage answers", async () => {
  const phone = createPhone();
  const { app } = await phone.start(0);
  app.leave(NEEDS_YOU, 0);
  const next = createReopenPage(phone.storage);
  const reading = next.read();
  next.forget();
  await reading;
  expect(pageToReopen(next.store.getState(), MINUTE)).toBeNull();
  expect((await phone.start(MINUTE)).page).toBeNull();
});

it("opens a page once when it crashes the app before it is on screen", async () => {
  const phone = createPhone();
  const { app } = await phone.start(0);
  app.leave(NEEDS_YOU, 0);
  expect((await phone.start(MINUTE)).page).toBe("needs-you");
  expect((await phone.start(MINUTE)).page).toBeNull();
});

it("knows the page at once when the app never stopped, as after Android's Back", async () => {
  const phone = createPhone();
  const { app } = await phone.start(0);
  app.leave(BOARD, 0);
  expect(pageToReopen(app.store.getState(), MINUTE)).toBe("board");
});

it("opens the last chat when the clock went back or the saved value is broken", async () => {
  const phone = createPhone();
  const { app } = await phone.start(10 * MINUTE);
  app.leave(NEEDS_YOU, 10 * MINUTE);
  expect((await phone.start(5 * MINUTE)).page).toBeNull();
  phone.setSaved("{not json");
  expect((await phone.start(10 * MINUTE)).page).toBeNull();
  phone.setSaved('{"page":"settings","leftAt":0}');
  expect((await phone.start(MINUTE)).page).toBeNull();
});
