/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  integer,
  nat,
  oneof,
  property,
  record,
} from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { seedHosts, setHostReached } from "@/test/seed-hosts";
import { AWAY_AFTER_MS } from "./host-reach";
import { useHostReaches } from "./use-host-reach";

const COMPUTERS = ["laptop", "desk", "attic"];

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  showApp(true);
  seedHosts([]);
  vi.useRealTimers();
});

function showApp(isVisible: boolean): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: isVisible ? "visible" : "hidden",
  });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
}

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

const openPage = () => renderHook(() => useHostReaches(COMPUTERS));
type Page = ReturnType<typeof openPage>;

/** Three computers that were here, and what a page he has open says of them. */
function openApp(): Page {
  cleanup();
  showApp(true);
  seedHosts(
    COMPUTERS.map((serverId) => ({
      serverId,
      label: serverId,
      online: { client: {}, features: {} },
    })),
  );
  return openPage();
}

const away = (page: Page) => COMPUTERS.filter((id) => page.result.current.get(id) === "away");

const change = oneof(
  record({
    computer: nat({ max: COMPUTERS.length - 1 }),
    reached: constantFrom("online" as const, "gave up" as const, "tries again" as const),
  }),
  record({ isVisible: boolean() }),
  constantFrom("opens another page" as const),
);

it("rule: every page calls a computer away once it was gone two seconds in the open app, whatever the others do", () => {
  assertProperty(
    property(
      array(record({ change, waitMs: integer({ min: 0, max: 3_000 }) }), { maxLength: 12 }),
      (steps) => {
        let page = openApp();
        let isVisible = true;
        /** How long each computer that is gone was gone while the app was open. */
        const goneMs = new Map<string, number>();
        for (const { change: next, waitMs } of steps) {
          if (next === "opens another page") {
            page.unmount();
            page = openPage();
          } else if ("isVisible" in next) {
            const isBack = next.isVisible && !isVisible;
            isVisible = next.isVisible;
            showApp(isVisible);
            // Back in the app, one that was not called away yet starts anew.
            for (const [id, ms] of goneMs) if (isBack && ms < AWAY_AFTER_MS) goneMs.set(id, 0);
          } else {
            const id = COMPUTERS[next.computer]!;
            setHostReached(id, next.reached);
            if (next.reached === "online") goneMs.delete(id);
            else if (!goneMs.has(id)) goneMs.set(id, 0);
          }
          wait(waitMs);
          if (isVisible) for (const [id, ms] of goneMs) goneMs.set(id, ms + waitMs);
          expect(away(page)).toEqual(
            COMPUTERS.filter((id) => (goneMs.get(id) ?? 0) >= AWAY_AFTER_MS),
          );
        }
      },
    ),
  );
});

it("counts from the drop, whatever another computer does and also on a page he opens later", () => {
  let page = openApp();
  setHostReached("laptop", "tries again");
  wait(1_500);
  setHostReached("desk", "gave up");
  page.unmount();
  page = openPage();
  expect(away(page)).toEqual([]);
  wait(500);
  expect(away(page)).toEqual(["laptop"]);
  wait(1_500);
  expect(away(page)).toEqual(["laptop", "desk"]);
});

it("counts a second drop from the start", () => {
  const page = openApp();
  setHostReached("laptop", "gave up");
  wait(1_000);
  setHostReached("laptop", "online");
  wait(500);
  setHostReached("laptop", "gave up");
  wait(1_000);
  expect(away(page)).toEqual([]);
  wait(1_000);
  expect(away(page)).toEqual(["laptop"]);
});
