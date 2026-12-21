import { describe, expect, it } from "vitest";
import {
  listProjectEndMoves,
  listProjectStatusDots,
  listProjectStripMoves,
  moveProjectStripEntry,
  resolveProjectStripShortcutKeys,
} from "./project-strip-model";

const KEYS = ["a", "b", "c", "d"];

describe("project strip shortcut keys", () => {
  it("gives the digit keys nothing while the strip is hidden for a single project", () => {
    expect(resolveProjectStripShortcutKeys(["only"])).toEqual([]);
  });

  it("numbers the first nine projects in strip order", () => {
    const keys = Array.from({ length: 11 }, (_, index) => `p${index}`);
    expect(resolveProjectStripShortcutKeys(keys)).toEqual(keys.slice(0, 9));
  });
});

describe("project strip menu moves", () => {
  it("offers only the moves that change the order, without repeating a one-step move", () => {
    expect(listProjectStripMoves({ projectKeys: KEYS, viewKey: "a" })).toEqual(["later", "bottom"]);
    // From second place, moving earlier already makes it first.
    expect(listProjectStripMoves({ projectKeys: KEYS, viewKey: "b" })).toEqual([
      "earlier",
      "later",
      "bottom",
    ]);
    // From second-to-last place, moving later already makes it last.
    expect(listProjectStripMoves({ projectKeys: KEYS, viewKey: "c" })).toEqual([
      "top",
      "earlier",
      "later",
    ]);
    expect(listProjectStripMoves({ projectKeys: KEYS, viewKey: "d" })).toEqual(["top", "earlier"]);
  });

  it("offers both end moves beside a drag whenever they change the order", () => {
    expect(listProjectEndMoves({ projectKeys: KEYS, viewKey: "a" })).toEqual(["bottom"]);
    expect(listProjectEndMoves({ projectKeys: KEYS, viewKey: "b" })).toEqual(["top", "bottom"]);
    expect(listProjectEndMoves({ projectKeys: KEYS, viewKey: "d" })).toEqual(["top"]);
    expect(listProjectEndMoves({ projectKeys: ["only"], viewKey: "only" })).toEqual([]);
  });

  it.each([
    { viewKey: "c", move: "top" as const, expected: ["c", "a", "b", "d"] },
    { viewKey: "c", move: "earlier" as const, expected: ["a", "c", "b", "d"] },
    { viewKey: "b", move: "later" as const, expected: ["a", "c", "b", "d"] },
    { viewKey: "a", move: "bottom" as const, expected: ["b", "c", "d", "a"] },
  ])("moves $viewKey $move", ({ viewKey, move, expected }) => {
    expect(moveProjectStripEntry({ projectKeys: KEYS, viewKey, move })).toEqual(expected);
  });
});

describe("project status dots", () => {
  const counts = (
    needsInput: number,
    failed: number,
    attention: number,
    running: number,
    waiting = 0,
    command = 0,
  ) => ({ needsInput, command, failed, attention, running, waiting });

  it("gives each chat a dot, asking first, then failed, done, working, waiting", () => {
    expect(listProjectStatusDots(counts(1, 0, 1, 1, 1))).toEqual({
      dots: ["needs_input", "attention", "running", "waiting"],
      more: false,
    });
  });

  it("cuts waiting chats first, then working ones, and shows a plus past four", () => {
    expect(listProjectStatusDots(counts(1, 0, 1, 2, 1))).toEqual({
      dots: ["needs_input", "attention", "running"],
      more: true,
    });
    expect(listProjectStatusDots(counts(1, 1, 1, 3))).toEqual({
      dots: ["needs_input", "failed", "attention"],
      more: true,
    });
  });

  it("puts chats that wait only on commands right after the ones that ask", () => {
    expect(listProjectStatusDots(counts(1, 1, 0, 0, 0, 1))).toEqual({
      dots: ["needs_input", "needs_command", "failed"],
      more: false,
    });
  });

  it("shows nothing for a project with no dotted chats", () => {
    expect(listProjectStatusDots(counts(0, 0, 0, 0))).toEqual({ dots: [], more: false });
  });
});
