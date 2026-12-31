import { describe, expect, test } from "vitest";
import { createTypingGate } from "./typing-gate";

/** A box as a phone has one: told to let go, it reports the lost focus only a moment later. */
function typedBox() {
  let focused = true;
  return {
    isFocused: () => focused,
    blur: () => {
      focused = false;
    },
  };
}

describe("typing gate", () => {
  test("a card goes away only after its box has let go of the keyboard", () => {
    const gate = createTypingGate();
    const box = typedBox();
    const done: string[] = [];
    gate.enter(box);
    gate.after(() => done.push("folded"));
    expect(box.isFocused()).toBe(false);
    expect(done).toEqual([]);
    gate.leave(box);
    expect(done).toEqual(["folded"]);
    gate.leave(box);
    expect(done).toEqual(["folded"]);
  });

  test("a key works at once when nothing is typed in", () => {
    const gate = createTypingGate();
    const box = typedBox();
    const done: string[] = [];
    gate.after(() => done.push("no box yet"));
    gate.enter(box);
    // The box lost the focus without saying so.
    box.blur();
    gate.after(() => done.push("box gone quiet"));
    expect(done).toEqual(["no box yet", "box gone quiet"]);
  });

  test("a box that reports late does not end the typing in the next one", () => {
    const gate = createTypingGate();
    const [first, second] = [typedBox(), typedBox()];
    const done: string[] = [];
    gate.enter(first);
    gate.enter(second);
    gate.leave(first);
    gate.after(() => done.push("folded"));
    expect(done).toEqual([]);
    gate.leave(second);
    expect(done).toEqual(["folded"]);
  });
});
