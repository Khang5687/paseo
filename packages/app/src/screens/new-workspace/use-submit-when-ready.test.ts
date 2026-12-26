/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import {
  array,
  assert as assertProperty,
  constantFrom,
  integer,
  option,
  property,
  record,
} from "fast-check";
import { expect, it } from "vitest";
import { resolveCreateReadiness } from "./create-notice";
import { useSubmitWhenReady } from "./use-submit-when-ready";

/** What the app knows about the host as it starts. */
interface Moment {
  provider: string | null;
  isConnected: boolean;
  isModelLoading: boolean;
}

/**
 * The New chat form of a device that remembers Claude, with Create pressed on `words` at `pressAt`,
 * and Cancel at `cancelAt` where it shows. Returns what it sent, and whether he took it back.
 */
function pressCreate(
  moments: readonly Moment[],
  pressAt: number,
  words: string,
  cancelAt: number | null = null,
) {
  const sent: { words: string; provider: string | null }[] = [];
  let isTakenBack = false;
  const { result, rerender, unmount } = renderHook(
    (moment: Moment) =>
      useSubmitWhenReady(
        resolveCreateReadiness({ ...moment, rememberedProvider: "claude" }) !== "waits",
        async (request: string) => {
          sent.push({ words: request, provider: moment.provider });
        },
      ),
    { initialProps: moments[0]! },
  );
  moments.forEach((moment, index) => {
    rerender(moment);
    if (index === pressAt) act(() => void result.current.submit(words));
    if (index === cancelAt && result.current.cancel) {
      isTakenBack = true;
      act(() => result.current.cancel?.());
    }
  });
  unmount();
  return { sent, isTakenBack };
}

const starting = record({
  provider: option(constantFrom("claude"), { freq: 1 }),
  isConnected: constantFrom(true, false),
  isModelLoading: constantFrom(true, false),
});
const READY: Moment = { provider: "claude", isConnected: true, isModelLoading: false };

it("rule: Create pressed before the host answers starts that chat once, with his model, or never after Cancel", () => {
  assertProperty(
    property(
      array(starting, { minLength: 1, maxLength: 6 }),
      integer({ min: 0, max: 5 }),
      option(integer({ min: 0, max: 5 })),
      (moments, at, cancelAt) => {
        const pressAt = at % moments.length;
        const all = [...moments, READY];
        const { sent, isTakenBack } = pressCreate(all, pressAt, "Fix the login", cancelAt);
        const settled = all
          .slice(pressAt)
          .find((moment) => moment.isConnected && (moment.provider || !moment.isModelLoading))!;
        if (isTakenBack) {
          expect(sent).toEqual([]);
          return;
        }
        expect(sent).toEqual([{ words: "Fix the login", provider: settled.provider }]);
      },
    ),
  );
});

it("sends at once when the model is known, and waits while the app still connects", () => {
  const connecting: Moment = { provider: null, isConnected: false, isModelLoading: false };
  expect(pressCreate([READY], 0, "Hi").sent).toHaveLength(1);
  expect(pressCreate([connecting], 0, "Hi").sent).toEqual([]);
  expect(pressCreate([connecting, READY], 0, "Hi").sent).toEqual([
    { words: "Hi", provider: "claude" },
  ]);
});

it("rule: a chat waits for the host only on a device that has a model for it", () => {
  assertProperty(
    property(starting, constantFrom("claude", null, undefined), (moment, rememberedProvider) => {
      const readiness = resolveCreateReadiness({ ...moment, rememberedProvider });
      const hasNone = moment.provider === null && rememberedProvider === null;
      if (hasNone) expect(readiness).toBe("needsModel");
      else if (!moment.isConnected) expect(readiness).toBe("waits");
      else expect(readiness === "ready").toBe(moment.provider !== null);
    }),
  );
});
