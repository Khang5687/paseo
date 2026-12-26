import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MovedPressGuard, type PressedView } from "./guard";

/** A button on the screen, with its label inside it when one is given. */
class Button implements PressedView {
  constructor(
    public y: number,
    private readonly label?: PressedView,
  ) {}
  width = 100;
  contains(other: PressedView): boolean {
    return other === this || other === this.label;
  }
  getBoundingClientRect() {
    return { x: 0, y: this.y, width: this.width, height: 30 };
  }
}

const FINGER = { x: 50, y: 15 };
let guard: MovedPressGuard;

beforeEach(() => {
  vi.useFakeTimers();
  guard = new MovedPressGuard();
});
afterEach(() => {
  guard.forget();
  vi.useRealTimers();
});

/** Presses a button that leaves after `ms`, as on a host's answer. */
function pressAndLeave(ms: number): void {
  const first = new Button(0);
  expect(guard.pressed(first, FINGER)).toBe(false);
  vi.advanceTimersByTime(ms);
  first.width = 0;
}

it("ignores the second press for a double tap after the pressed thing left, however late", () => {
  for (const ms of [0, 900]) {
    pressAndLeave(ms);
    vi.advanceTimersByTime(300);
    expect(guard.pressed(new Button(0), FINGER)).toBe(true);
    vi.advanceTimersByTime(500);
    expect(guard.pressed(new Button(0), FINGER)).toBe(false);
  }
});

it("lets a press elsewhere through at once", () => {
  pressAndLeave(0);
  vi.advanceTimersByTime(60);
  expect(guard.pressed(new Button(60), { x: 50, y: 75 })).toBe(false);
});

it("lets the same thing be pressed again wherever it went, by its label or its edge", () => {
  const label = new Button(0);
  const button = new Button(0, label);
  for (const [first, second] of [
    [button, label],
    [label, button],
  ] as const) {
    guard.pressed(first, FINGER);
    button.y += 20;
    label.y += 20;
    expect(guard.pressed(second, FINGER)).toBe(false);
    guard.forget();
  }
});

it("does not take a button that shrinks while it is pressed for one that moved", () => {
  const first = new Button(0);
  guard.pressed(first, FINGER);
  first.y = 1;
  expect(guard.pressed(new Button(0), FINGER)).toBe(false);
});

it("does not take words without a box of their own for a thing that left", () => {
  const link = new Button(0);
  link.width = 0;
  guard.pressed(link, FINGER);
  vi.advanceTimersByTime(60);
  expect(guard.pressed(new Button(0), FINGER)).toBe(false);
});

it("knows nothing of the last press once the finger scrolls", () => {
  pressAndLeave(0);
  vi.advanceTimersByTime(60);
  guard.forget();
  expect(guard.pressed(new Button(0), FINGER)).toBe(false);
});
