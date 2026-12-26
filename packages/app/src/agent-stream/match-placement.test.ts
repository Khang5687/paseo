import { expect, it } from "vitest";
import { placeMatch } from "./match-placement";

// A phone with the keyboard up: 200 points are free, from 400 to 600.
const PHONE = {
  coveredTop: 400,
  coveredBottom: 100,
  viewportHeight: 700,
  contentHeight: 10_000,
  rowTop: 5000,
  rowHeight: 150,
  depth: 0.9,
  topRoom: 0,
  scrollOffset: 0,
};

/** Where the message and its words end up in the list, as the native scroll view clamps it. */
function landed(input: typeof PHONE) {
  const placed = placeMatch(input);
  const rowTop = input.rowTop + placed.topRoom;
  const end = input.contentHeight + placed.topRoom - input.viewportHeight;
  const top = rowTop - Math.min(Math.max(0, rowTop - placed.viewOffset), end);
  return { top, words: top + input.depth * input.rowHeight, topRoom: placed.topRoom };
}

it("puts a message that fits at the top of the free area", () => {
  expect(landed(PHONE)).toMatchObject({ top: 400, topRoom: 0 });
});

it("keeps the words of a taller message in the free area, also when their depth is a bit off", () => {
  for (const error of [-0.15, 0, 0.15]) {
    const guess = { ...PHONE, rowHeight: 600, depth: 0.7 * (1 + error) };
    // The time row under the text is 48 points.
    const words = landed(guess).top + 0.7 * 552;
    expect(words).toBeGreaterThan(440);
    expect(words).toBeLessThan(585);
  }
  // Words near its start leave the start in view.
  expect(landed({ ...PHONE, rowHeight: 2000, depth: 0.01 }).top).toBe(400);
});

it("knows when the match is in view already", () => {
  const at = (top: number, rowHeight = 150) =>
    placeMatch({ ...PHONE, rowHeight, depth: 0.5, scrollOffset: PHONE.rowTop - top }).inView;
  expect([399, 450, 451].map((top) => at(top))).toEqual([true, true, true]);
  expect([390, 460].map((top) => at(top))).toEqual([false, false]);
  // The words of the tall one are 276 points down.
  expect([224, 130, 290].map((top) => at(top, 600))).toEqual([true, false, true]);
  expect(at(320, 600)).toBe(false);
});

it("does not aim again at words that the end of the chat keeps out of the free area", () => {
  const newest = { ...PHONE, rowTop: 9000, rowHeight: 1000, depth: 1 };
  const end = PHONE.contentHeight - PHONE.viewportHeight;
  expect(placeMatch({ ...newest, scrollOffset: end }).inView).toBe(true);
  expect(placeMatch({ ...newest, scrollOffset: end - 50 }).inView).toBe(false);
});

it("adds room above the oldest message, once", () => {
  const oldest = { ...PHONE, rowTop: 80 };
  expect(landed(oldest)).toMatchObject({ top: 400, topRoom: 320 });
  expect(landed({ ...oldest, topRoom: 320 })).toMatchObject({ top: 400, topRoom: 320 });
  expect(landed({ ...PHONE, topRoom: 320 }).topRoom).toBe(320);
});

it("never aims past the end of the chat", () => {
  const newest = { ...PHONE, rowTop: 9000, rowHeight: 900, depth: 1 };
  const { viewOffset } = placeMatch(newest);
  expect(newest.rowTop - viewOffset).toBeLessThanOrEqual(
    newest.contentHeight - newest.viewportHeight,
  );
  expect(landed(newest).words).toBeLessThanOrEqual(600);
});
