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
import { isProviderStillResolving } from "./create-notice";
import { useSubmitWhenReady } from "./use-submit-when-ready";

/** What the app knows about the host as it starts. */
interface Moment {
  provider: string | null;
  isConnected: boolean;
  isModelLoading: boolean;
}

/** The New chat form with Create pressed on `words` at `pressAt`; returns what it sent, and when. */
function sentWhilePressing(moments: readonly Moment[], pressAt: number, words: string) {
  const sent: { words: string; provider: string | null }[] = [];
  const { result, rerender, unmount } = renderHook(
    (moment: Moment) =>
      useSubmitWhenReady(!isProviderStillResolving(moment), async (request: string) => {
        sent.push({ words: request, provider: moment.provider });
      }),
    { initialProps: moments[0]! },
  );
  moments.forEach((moment, index) => {
    rerender(moment);
    if (index === pressAt) act(() => void result.current(words));
  });
  unmount();
  return sent;
}

const starting = record({
  provider: option(constantFrom("claude"), { freq: 1 }),
  isConnected: constantFrom(true, false),
  isModelLoading: constantFrom(true, false),
});
const READY: Moment = { provider: "claude", isConnected: true, isModelLoading: false };

it("rule: Create pressed before the model is known starts that chat once, with it", () => {
  assertProperty(
    property(
      array(starting, { minLength: 1, maxLength: 6 }),
      integer({ min: 0, max: 5 }),
      (moments, at) => {
        const pressAt = at % moments.length;
        const sent = sentWhilePressing([...moments, READY], pressAt, "Fix the login");
        const settled = [...moments, READY]
          .slice(pressAt)
          .find((moment) => moment.provider || (moment.isConnected && !moment.isModelLoading))!;
        expect(sent).toEqual([{ words: "Fix the login", provider: settled.provider }]);
      },
    ),
  );
});

it("sends at once when the model is known, and waits while the app still connects", () => {
  const connecting: Moment = { provider: null, isConnected: false, isModelLoading: false };
  expect(sentWhilePressing([READY], 0, "Hi")).toHaveLength(1);
  expect(sentWhilePressing([connecting], 0, "Hi")).toEqual([]);
  expect(sentWhilePressing([connecting, READY], 0, "Hi")).toEqual([
    { words: "Hi", provider: "claude" },
  ]);
});
