import { act, Profiler, type ReactElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { Animated, Text, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error TS5097: the explicit extension keeps the web file from shadowing it.
import { ElapsedText as NativeElapsedText } from "./elapsed-text.tsx";
import { SegmentGauge } from "./gauge";
import type { BoardGauge } from "./gauges";
import { Annunciator, ElapsedReadout } from "./parts";
import { MINUTE_MS, useNow } from "./use-now";

// The board stays open for hours, and every render on a phone or tablet leaves a copy of the tree
// for the garbage collector. These hold what a second may render.

const START = new Date("2026-12-22T10:00:10Z").getTime();
const HOUR_MS = 60 * MINUTE_MS;

const GAUGE: BoardGauge = {
  key: "five-hour",
  account: "Claude",
  label: "5-hour",
  usedPct: 40,
  resetsAt: new Date(START + 2 * HOUR_MS).toISOString(),
  tone: "normal",
};

let renders: Record<string, number> = {};

function count(id: string): void {
  renders[id] = (renders[id] ?? 0) + 1;
}

function Counted({ id, children }: { id: string; children: ReactElement }): ReactElement {
  return (
    <Profiler id={id} onRender={count}>
      {children}
    </Profiler>
  );
}

function MinuteClock(): ReactElement {
  return <Text testID="clock">{new Date(useNow(MINUTE_MS)).toISOString().slice(11, 16)}</Text>;
}

function pass(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  renders = {};
  vi.useFakeTimers({ now: START, toFake: ["setInterval", "clearInterval", "Date"] });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("a second on the board", () => {
  it("renders the counting text and nothing around it", () => {
    const { getByText, getByTestId } = render(
      <View>
        <Counted id="timer">
          <ElapsedReadout since={START} seconds />
        </Counted>
        <Counted id="row">
          <ElapsedReadout since={START - 3 * MINUTE_MS} />
        </Counted>
        <Counted id="clock">
          <MinuteClock />
        </Counted>
        <Counted id="gauge">
          <SegmentGauge gauge={GAUGE} />
        </Counted>
        <Counted id="lamp">
          <Annunciator count={2} label="NEED YOU" tone="ask" flashing />
        </Counted>
      </View>,
    );
    renders = {};

    for (let second = 0; second < 5; second++) pass(1000);
    expect(getByText("0:05")).toBeDefined();
    expect(renders).toEqual({ timer: 5 });

    // The minute turns over.
    for (let second = 0; second < 50; second++) pass(1000);
    expect(getByTestId("clock").textContent).toBe("10:01");
    expect(getByText("3m")).toBeDefined();
    expect(renders).toEqual({ timer: 55, row: 1, clock: 1, gauge: 1 });
  });

  it("renders nothing while a long wait still reads the same", () => {
    const { getByText } = render(
      <Counted id="timer">
        <ElapsedReadout since={START - 26 * HOUR_MS} seconds />
      </Counted>,
    );
    renders = {};
    for (let second = 0; second < 10; second++) pass(1000);
    expect(getByText("1d 02h")).toBeDefined();
    expect(renders).toEqual({});
  });

  it("renders nothing for a timer off the screen, and catches up on its return", () => {
    const { getByText, getByTestId } = render(
      <View testID="page">
        <Counted id="timer">
          <ElapsedReadout since={START} seconds />
        </Counted>
      </View>,
    );
    const page = getByTestId("page");
    renders = {};
    page.style.marginTop = `${window.innerHeight + 10}px`;
    for (let second = 0; second < 5; second++) pass(1000);
    expect(renders).toEqual({});

    page.style.marginTop = "0px";
    pass(1000);
    expect(getByText("0:06")).toBeDefined();
    expect(renders).toEqual({ timer: 1 });
  });

  it("renders nothing while the app is in the background", () => {
    const { getByText } = render(
      <Counted id="timer">
        <ElapsedReadout since={START} seconds />
      </Counted>,
    );
    renders = {};
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    for (let second = 0; second < 5; second++) pass(1000);
    expect(renders).toEqual({});

    visibility.mockReturnValue("visible");
    pass(1000);
    expect(getByText("0:06")).toBeDefined();
  });

  it("turns a native timer's seconds only once the new minute is on screen", () => {
    const digits: string[] = [];
    let container: HTMLElement | null = null;
    // A browser has no native driver, so the digits get plain values that note what they are told.
    const Value = Animated.Value;
    vi.spyOn(Animated, "Value").mockImplementation(function (start: number) {
      const value = new Value(start);
      const setValue = value.setValue.bind(value);
      value.setValue = (digit) => {
        digits.push(`${container?.textContent?.split(":")[0]}: ${digit}`);
        setValue(digit);
      };
      return value;
    });
    container = render(<NativeElapsedText since={START - 58_000} />).container;
    digits.length = 0;

    pass(1000);
    expect(digits).toEqual(["0: 9"]);
    pass(1000);
    expect(digits).toEqual(["0: 9", "1: 0", "1: 0"]);
    pass(1000);
    expect(digits.at(-1)).toBe("1: 1");
  });

  it("stops the clock with its last reader", () => {
    const { unmount } = render(<ElapsedReadout since={START} seconds />);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
