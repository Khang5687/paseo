/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { array, assert as assertProperty, integer, property } from "fast-check";
import type { FlatList } from "react-native";
import { afterEach, describe, expect, it, test, vi } from "vitest";
import {
  getScrollOffsetToRevealItem,
  resolveInitialScrollIndex,
  useRevealActiveFlatListRow,
} from "./scroll-reveal";

const FRAME_MS = 16;
const ROW_COUNT = 100;

/** A list that knows where a row is only some frames after it was first asked to show it. */
function slowList(framesLate: number) {
  const askedAt = new Map<number, number>();
  let shownRow = 0;
  let fail = (_info: { index: number; averageItemLength: number }) => {};
  const list = {
    scrollToOffset: ({ offset }: { offset: number }) => {
      if (offset === 0) shownRow = 0;
    },
    scrollToEnd: () => {},
    scrollToIndex: ({ index }: { index: number }) => {
      if (!askedAt.has(index)) askedAt.set(index, Date.now());
      if (Date.now() - askedAt.get(index)! >= framesLate * FRAME_MS) shownRow = index;
      else fail({ index, averageItemLength: 40 });
    },
  } as unknown as FlatList<string>;
  return {
    ref: { current: list },
    shownRow: () => shownRow,
    onFail: (listener: typeof fail) => {
      fail = listener;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

test("rule: the list shows the row he chose with the keyboard, however late it draws that row", () => {
  vi.useFakeTimers();
  assertProperty(
    property(
      array(integer({ min: 0, max: ROW_COUNT - 1 }), { minLength: 1, maxLength: 6 }),
      integer({ min: 0, max: 30 }),
      (rows, framesLate) => {
        const list = slowList(framesLate);
        const { rerender, unmount } = renderHook(
          ({ activeIndex }: { activeIndex: number }) => {
            const handlers = useRevealActiveFlatListRow<string>({
              listRef: list.ref,
              itemCount: ROW_COUNT,
              activeIndex,
            });
            list.onFail(handlers.onScrollToIndexFailed);
          },
          { initialProps: { activeIndex: 0 } },
        );
        for (const activeIndex of rows) rerender({ activeIndex });
        vi.advanceTimersByTime(40 * FRAME_MS);
        expect(list.shownRow()).toBe(rows.at(-1));
        unmount();
      },
    ),
  );
});

describe("getScrollOffsetToRevealItem", () => {
  it("keeps the offset when the item is already inside the viewport", () => {
    expect(
      getScrollOffsetToRevealItem({
        currentOffset: 40,
        viewportHeight: 200,
        itemTop: 100,
        itemHeight: 40,
      }),
    ).toBe(40);
  });

  it("scrolls up to the item top when the item is above the viewport", () => {
    expect(
      getScrollOffsetToRevealItem({
        currentOffset: 300,
        viewportHeight: 200,
        itemTop: 240,
        itemHeight: 40,
      }),
    ).toBe(240);
  });

  it("scrolls down just far enough to reveal the item bottom", () => {
    expect(
      getScrollOffsetToRevealItem({
        currentOffset: 0,
        viewportHeight: 200,
        itemTop: 380,
        itemHeight: 40,
      }),
    ).toBe(220);
  });

  it("stays put before the viewport has been measured", () => {
    expect(
      getScrollOffsetToRevealItem({
        currentOffset: 120,
        viewportHeight: 0,
        itemTop: 400,
        itemHeight: 40,
      }),
    ).toBe(120);
  });
});

describe("resolveInitialScrollIndex", () => {
  it("stays at the top when the selected item is already in the first viewport", () => {
    expect(resolveInitialScrollIndex({ selectedIndex: 0, itemCount: 20, visibleCount: 5 })).toBe(
      undefined,
    );
    expect(resolveInitialScrollIndex({ selectedIndex: 4, itemCount: 20, visibleCount: 5 })).toBe(
      undefined,
    );
  });

  it("centers a deeper selected item inside the visible viewport", () => {
    expect(resolveInitialScrollIndex({ selectedIndex: 9, itemCount: 236, visibleCount: 5 })).toBe(
      7,
    );
  });

  it("clamps near the end so the bottom viewport stays full", () => {
    expect(resolveInitialScrollIndex({ selectedIndex: 235, itemCount: 236, visibleCount: 5 })).toBe(
      231,
    );
    expect(resolveInitialScrollIndex({ selectedIndex: 19, itemCount: 20, visibleCount: 7 })).toBe(
      13,
    );
  });

  it("returns undefined for empty or out-of-range selections", () => {
    expect(resolveInitialScrollIndex({ selectedIndex: null, itemCount: 20, visibleCount: 5 })).toBe(
      undefined,
    );
    expect(resolveInitialScrollIndex({ selectedIndex: 5, itemCount: 3, visibleCount: 5 })).toBe(
      undefined,
    );
  });
});
