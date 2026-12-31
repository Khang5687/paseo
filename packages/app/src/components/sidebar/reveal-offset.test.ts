import { assert as assertProperty, array, integer, property } from "fast-check";
import { expect, it } from "vitest";
import { resolveRevealOffset } from "./reveal-offset";

const ROW = 56;

/** A list of rows with the open chat among them, scrolled anywhere. */
const lists = property(
  array(integer({ min: 40, max: 72 }), { minLength: 1, maxLength: 60 }),
  integer({ min: 0, max: 59 }),
  integer({ min: 0, max: 100 }),
  integer({ min: 24, max: 80 }),
  (heights, pick, scrolledPercent, endInset) => {
    const open = pick % heights.length;
    const start = heights.slice(0, open).reduce((sum, height) => sum + height, 0);
    const contentSize = heights.reduce((sum, height) => sum + height, endInset);
    const viewSize = 600;
    const offset = (Math.max(0, contentSize - viewSize) * scrolledPercent) / 100;
    const size = heights[open]!;
    const next =
      resolveRevealOffset({ viewSize, endInset, contentSize, offset, start, size }) ?? offset;
    expect(start).toBeGreaterThanOrEqual(next - 0.001);
    expect(start + size).toBeLessThanOrEqual(next + viewSize - endInset + 0.001);
    expect(next).toBeLessThanOrEqual(Math.max(0, contentSize - viewSize));
  },
);

it("rule: the list shows the open chat's row when it opens, however far down the chat is", () => {
  assertProperty(lists);
});

const phone = { viewSize: 600, endInset: 0, contentSize: 200 * ROW, size: ROW };

it("scrolls to an open chat six screens down and leaves its neighbours around it", () => {
  const start = 96 * ROW;
  expect(resolveRevealOffset({ ...phone, offset: 0, start })).toBe(start - (600 - ROW) / 2);
});

it("leaves the list alone when the row is on the screen, and nudges one that is cut off", () => {
  expect(resolveRevealOffset({ ...phone, offset: 0, start: 2 * ROW })).toBeNull();
  expect(resolveRevealOffset({ ...phone, offset: 0, start: 10 * ROW })).toBe(16);
  expect(resolveRevealOffset({ ...phone, offset: 30, start: 0 })).toBe(0);
});
