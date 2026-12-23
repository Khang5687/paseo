import { describe, expect, it } from "vitest";
import { createNearRows } from "./near-rows";

const ROW_HEIGHT = 36;

function setup(rows: number, firstRows = 10) {
  let idleStep: (() => void) | null = null;
  const nearRows = createNearRows({
    rowHeight: ROW_HEIGHT,
    firstRows,
    whenIdle: (step) => {
      idleStep = step;
      return () => {
        idleStep = null;
      };
    },
  });
  const keys = Array.from({ length: rows }, (_, index) => `row-${index}`);
  nearRows.setOrder(keys);
  return {
    nearRows,
    keys,
    built: () => keys.filter(nearRows.isNear).length,
    runIdleStep: () => {
      const step = idleStep;
      idleStep = null;
      step?.();
      return step !== null;
    },
  };
}

describe("near rows", () => {
  it("builds only the first rows until the app is idle, then all of them", () => {
    const { nearRows, built, runIdleStep } = setup(100);
    expect(built()).toBe(10);
    nearRows.start();
    expect(built()).toBe(10);
    while (runIdleStep()) {
      // Each step builds a few more.
    }
    expect(built()).toBe(100);
  });

  it("builds every row a scroll brings on screen, and all rows above it", () => {
    const { nearRows, keys } = setup(200);
    nearRows.scrolled({ top: 100 * ROW_HEIGHT, height: 20 * ROW_HEIGHT });
    for (const key of keys.slice(0, 120)) expect(nearRows.isNear(key)).toBe(true);
    expect(nearRows.isNear("row-199")).toBe(false);
  });

  it("keeps a built row built when it moves down, and builds the row that takes its place", () => {
    const { nearRows, keys } = setup(100);
    nearRows.setOrder(["row-99", ...keys.slice(0, 99)]);
    expect(nearRows.isNear("row-99")).toBe(true);
    expect(nearRows.isNear("row-9")).toBe(true);
  });

  it("goes on when more chats arrive after it was done", () => {
    const { nearRows, runIdleStep } = setup(5);
    nearRows.start();
    expect(runIdleStep()).toBe(false);
    nearRows.setOrder(Array.from({ length: 40 }, (_, index) => `late-${index}`));
    expect(nearRows.isNear("late-39")).toBe(false);
    while (runIdleStep()) {
      // Each step builds a few more.
    }
    expect(nearRows.isNear("late-39")).toBe(true);
  });

  it("tells its listeners only when a row was built", () => {
    const { nearRows, keys } = setup(100);
    let calls = 0;
    nearRows.subscribe(() => {
      calls += 1;
    });
    nearRows.setOrder([...keys]);
    nearRows.scrolled({ top: 0, height: ROW_HEIGHT });
    expect(calls).toBe(0);
    nearRows.scrolled({ top: 50 * ROW_HEIGHT, height: ROW_HEIGHT });
    expect(calls).toBe(1);
  });
});
