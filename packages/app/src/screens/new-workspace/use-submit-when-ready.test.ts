/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  integer,
  option,
  property,
  record,
} from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveCreateReadiness } from "./create-notice";
import { useSubmitWhenReady, type HeldRequests } from "./use-submit-when-ready";

/** What the app knows about the host as it starts. */
interface Moment {
  provider: string | null;
  isConnected: boolean;
  isModelLoading: boolean;
}

/** When the app draws the form anew: after `gapMs` without one, or while the old one still stands. */
interface Redraw {
  at: number;
  gapMs: number;
  isOldOneLeft: boolean;
}

/**
 * The New chat form of a device that remembers Claude, with Create pressed on `words` at `pressAt`,
 * and Cancel at `cancelAt` where it shows. The app draws the form anew at each of `redraws`, as it
 * does when the theme changes. `waitsMs` is the time after each moment. Returns what it sent, and
 * whether he took it back.
 */
function pressCreate(
  moments: readonly Moment[],
  pressAt: number,
  words: string,
  {
    cancelAt = null,
    redraws = [],
    waitsMs = [],
  }: { cancelAt?: number | null; redraws?: readonly Redraw[]; waitsMs?: readonly number[] } = {},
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
    const redraw = redraws.find(({ at }) => at === index);
    if (redraw?.isOldOneLeft) {
      const old = form;
      form = draw(moments[index - 1] ?? moment);
      old.rerender(moment);
      form.rerender(moment);
      old.unmount();
    } else if (redraw) {
      form.unmount();
      vi.advanceTimersByTime(redraw.gapMs);
      form = draw(moment);
    } else form.rerender(moment);
    if (index === pressAt) act(() => void form.result.current.submit(words));
    if (index === cancelAt && form.result.current.cancel) {
      isTakenBack = true;
      act(() => form.result.current.cancel?.());
    }
    act(() => void vi.advanceTimersByTime(waitsMs[index] ?? 0));
  });
  form.unmount();
  return { sent, isTakenBack };
}

const starting = record({
  provider: option(constantFrom("claude"), { freq: 1 }),
  isConnected: constantFrom(true, false),
  isModelLoading: constantFrom(true, false),
});
const LOADING: Moment = { provider: null, isConnected: true, isModelLoading: true };
const READY: Moment = { provider: "claude", isConnected: true, isModelLoading: false };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("rule: Create pressed before the host answers starts that chat once, with his model, or never after Cancel", () => {
  assertProperty(
    property(
      array(starting, { minLength: 1, maxLength: 6 }),
      integer({ min: 0, max: 5 }),
      option(integer({ min: 0, max: 5 })),
      array(
        record({
          at: integer({ min: 0, max: 6 }),
          gapMs: integer({ min: 0, max: 900 }),
          isOldOneLeft: boolean(),
        }),
        { maxLength: 3 },
      ),
      array(integer({ min: 0, max: 3_000 }), { maxLength: 7 }),
      (moments, at, cancelAt, redraws, waitsMs) => {
        const pressAt = at % moments.length;
        const all = [...moments, READY];
        const { sent, isTakenBack } = pressCreate(all, pressAt, "Fix the login", {
          cancelAt,
          redraws,
          waitsMs,
        });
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

it("starts a waiting chat once when the host answers long after the form was gone for a moment", () => {
  for (const isOldOneLeft of [false, true]) {
    const { sent } = pressCreate([LOADING, LOADING, READY], 0, "Hi", {
      redraws: [{ at: 1, gapMs: 500, isOldOneLeft }],
      waitsMs: [0, 2_000],
    });
    expect(sent).toEqual([{ words: "Hi", provider: "claude" }]);
  }
});

it("drops a chat that waits once the form is closed", () => {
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
