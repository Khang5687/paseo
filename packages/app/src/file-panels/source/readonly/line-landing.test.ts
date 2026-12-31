import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLineLanding } from "./line-landing";
import { createRowHeights } from "./row-heights";

const VIEW = 600;
const FIRST_ROWS = 24;

/** A list that draws the rows around the view and stands in a guess for the rest, as FlatList does. */
function openList(real: number[]) {
  const heights = createRowHeights(20);
  const boxes = new Map<number, { top: number; height: number }>();
  let offset = 0;
  const landing = createLineLanding({
    lineCount: () => real.length,
    viewHeight: () => VIEW,
    boxOf: (index) => boxes.get(index),
    scrollNear: (index) => {
      const row = heights.layoutOf(index);
      scroll(row.offset - (VIEW - row.length) / 2);
    },
    scrollTo: scroll,
  });

  function scroll(to: number) {
    offset = Math.max(0, to);
    setTimeout(draw, 16);
  }

  function draw() {
    const before = JSON.stringify([...boxes]);
    boxes.clear();
    let top = 0;
    real.forEach((height, index) => {
      const guess = heights.layoutOf(index);
      const near =
        guess.offset + guess.length > offset - 4 * VIEW && guess.offset < offset + 5 * VIEW;
      const drawn = near || index < FIRST_ROWS;
      if (drawn) boxes.set(index, { top, height });
      top += drawn ? height : guess.length;
    });
    for (const [index, box] of boxes) heights.set(index, box.height);
    if (JSON.stringify([...boxes]) === before) return;
    landing.changed();
    setTimeout(draw, 16);
  }

  draw();
  return {
    landing,
    scroll,
    offset: () => offset,
    /** Where the line starts in the view, and where it should. */
    startOf: (index: number) => (boxes.get(index)?.top ?? Infinity) - offset,
    middleFor: (index: number) => Math.max(0, (VIEW - real[index]) / 2),
  };
}

/** Paragraphs of up to 60 rows between short lines, like a Markdown document. */
const prose = Array.from({ length: 900 }, (_, line) =>
  line % 3 === 0 ? 17 * (1 + (line % 61)) : 17,
);

describe("createLineLanding", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it.each([60, 139, 500, 751])("reaches line %i among long lines and comes to rest", (line) => {
    const list = openList(prose);
    list.landing.start(line);
    vi.advanceTimersByTime(10_000);

    expect(list.startOf(line)).toBe(list.middleFor(line));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves the reader's scroll alone once the line was reached", () => {
    const list = openList(prose);
    list.landing.start(500);
    vi.advanceTimersByTime(10_000);
    const reached = list.offset();

    list.scroll(reached - 2000);
    vi.advanceTimersByTime(10_000);

    expect(list.offset()).toBe(reached - 2000);
  });

  it("stops when a finger scrolls before the line is reached", () => {
    const list = openList(prose);
    list.landing.start(500);
    list.landing.stop();
    list.scroll(100);
    vi.advanceTimersByTime(10_000);

    expect(list.offset()).toBe(100);
  });
});
