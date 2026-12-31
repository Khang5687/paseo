import { assert as assertProperty, integer, property } from "fast-check";
import { describe, expect, it } from "vitest";
import { retainDiffViewport, scrollTopRevealing } from "./viewport";

it("rule: opening a review comment box shows it whole above the keyboard, and moves no further", () => {
  assertProperty(
    property(
      integer({ min: 0, max: 20_000 }),
      integer({ min: 40, max: 500 }),
      integer({ min: 0, max: 20_000 }),
      integer({ min: 60, max: 900 }),
      (top, height, scrolledTo, room) => {
        const box = { top, bottom: top + height };
        const next = scrollTopRevealing(box, scrolledTo, room) ?? scrolledTo;
        const isShown = (from: number) => from <= box.top && from + room >= box.bottom;
        if (height > room) {
          // Too tall for the room: its first line shows, where he starts to type.
          expect(next <= box.top && next + room > box.top).toBe(true);
          return;
        }
        expect(isShown(next)).toBe(true);
        if (next !== scrolledTo) {
          // One pixel less would leave a part of it hidden.
          expect(isShown(next + Math.sign(scrolledTo - next))).toBe(false);
        }
      },
    ),
  );
});

describe("scrollTopRevealing", () => {
  const box = { top: 500, bottom: 640 };

  it("stays put while the box shows whole", () => {
    expect(scrollTopRevealing(box, 400, 300)).toBeNull();
    expect(scrollTopRevealing(box, 500, 140)).toBeNull();
  });

  it("scrolls a box under the keyboard up until its buttons show", () => {
    expect(scrollTopRevealing(box, 200, 300)).toBe(340);
  });

  it("scrolls back to a box above the view", () => {
    expect(scrollTopRevealing(box, 560, 300)).toBe(500);
  });

  it("shows the top of a box taller than the space left", () => {
    expect(scrollTopRevealing(box, 200, 100)).toBe(500);
  });

  it("never scrolls above the first line", () => {
    expect(scrollTopRevealing({ top: -28, bottom: 120 }, 40, 300)).toBe(0);
  });
});

describe("retainDiffViewport", () => {
  it("waits for the first positive layout", () => {
    const initial = { width: 0, height: 0 };

    expect(retainDiffViewport(initial, { width: 0, height: 700 })).toBe(initial);
    expect(retainDiffViewport(initial, { width: 390, height: 0 })).toBe(initial);
    expect(retainDiffViewport(initial, { width: 390, height: 700 })).toEqual({
      width: 390,
      height: 700,
    });
  });

  it("preserves the completed viewport while a retained panel is hidden", () => {
    const visible = { width: 390, height: 700 };

    expect(retainDiffViewport(visible, { width: 0, height: 0 })).toBe(visible);
  });

  it("accepts a real resize and preserves identity for duplicate layouts", () => {
    const current = { width: 390, height: 700 };

    expect(retainDiffViewport(current, current)).toBe(current);
    expect(retainDiffViewport(current, { width: 700, height: 390 })).toEqual({
      width: 700,
      height: 390,
    });
  });
});
