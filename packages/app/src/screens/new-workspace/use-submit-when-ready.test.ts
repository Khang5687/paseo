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
import { expect, it, vi } from "vitest";
import { resolveCreateReadiness } from "./create-notice";
import { useSubmitWhenReady, type HeldRequests } from "./use-submit-when-ready";

/** What the app knows about the host as it starts. */
interface Moment {
  provider: string | null;
  isConnected: boolean;
  isModelLoading: boolean;
}

/**
 * The New chat form of a device that remembers Claude, with Create pressed on `words` at `pressAt`,
 * and Cancel at `cancelAt` where it shows. At each of `redrawnAt` the app draws the form anew, as it
 * does when the theme changes. Returns what it sent, and whether he took it back.
 */
function pressCreate(
  moments: readonly Moment[],
  pressAt: number,
  words: string,
  cancelAt: number | null = null,
  redrawnAt: readonly number[] = [],
) {
  const requests: HeldRequests<string> = new Map();
  const sent: { words: string; provider: string | null }[] = [];
  let isTakenBack = false;
  const draw = (initialProps: Moment) =>
    renderHook(
      (moment: Moment) =>
        useSubmitWhenReady({
          requests,
          form: "new",
          isReady: resolveCreateReadiness({ ...moment, rememberedProvider: "claude" }) !== "waits",
          submit: async (request: string) => {
            sent.push({ words: request, provider: moment.provider });
          },
        }),
      { initialProps },
    );
  let form = draw(moments[0]!);
  moments.forEach((moment, index) => {
    if (redrawnAt.includes(index)) {
      form.unmount();
      form = draw(moment);
    } else form.rerender(moment);
    if (index === pressAt) act(() => void form.result.current.submit(words));
    if (index === cancelAt && form.result.current.cancel) {
      isTakenBack = true;
      act(() => form.result.current.cancel?.());
    }
  });
  form.unmount();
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
      array(integer({ min: 0, max: 6 }), { maxLength: 3 }),
      (moments, at, cancelAt, redrawnAt) => {
        const pressAt = at % moments.length;
        const all = [...moments, READY];
        const { sent, isTakenBack } = pressCreate(
          all,
          pressAt,
          "Fix the login",
          cancelAt,
          redrawnAt,
        );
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

it("drops a chat that waits once he leaves the form", () => {
  vi.useFakeTimers();
  const requests: HeldRequests<string> = new Map();
  const sent: string[] = [];
  const open = (isReady: boolean) =>
    renderHook(() =>
      useSubmitWhenReady({
        requests,
        form: "new",
        isReady,
        submit: async (request: string) => void sent.push(request),
      }),
    );
  const form = open(false);
  act(() => void form.result.current.submit("Hi"));
  form.unmount();
  vi.advanceTimersByTime(5_000);
  expect(open(true).result.current.cancel).toBeNull();
  expect(sent).toEqual([]);
  vi.useRealTimers();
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
