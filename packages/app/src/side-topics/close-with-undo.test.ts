import { expect, it, vi } from "vitest";
import { closeWithUndo } from "./close-with-undo";

type Step = "undo" | "gone";

/** A host with one topic, and the Undo offer as the toast host runs it: gone once, at most. */
function closeTopic(hostFails: boolean) {
  const world = { hidden: false, onHost: true, errors: 0, reopened: 0 };
  let offer: { onUndo: () => void; onGone: () => void } | null = null;
  let onScreen = true;
  const end = () => {
    if (!onScreen) return;
    onScreen = false;
    offer?.onGone();
  };
  closeWithUndo({
    setHidden: (hidden) => {
      world.hidden = hidden;
    },
    remove: async () => {
      if (hostFails) throw new Error("offline");
      world.onHost = false;
    },
    offerUndo: (input) => {
      offer = input;
      return end;
    },
    onUndone: () => {
      world.reopened += 1;
    },
    onFailed: () => {
      world.errors += 1;
    },
  });
  const act = (step: Step) => (step === "undo" ? offer?.onUndo() : end());
  return { world, act };
}

const ORDERS: Step[][] = [
  ["undo"],
  ["gone"],
  ["undo", "undo"],
  ["undo", "gone"],
  ["gone", "undo"],
  ["gone", "gone"],
  ["undo", "gone", "undo"],
  ["gone", "undo", "gone"],
];

it("hides the topic at once and keeps it on the host while Undo is on offer", () => {
  const { world } = closeTopic(false);
  expect(world).toEqual({ hidden: true, onHost: true, errors: 0, reopened: 0 });
});

it("rule: a closed topic is deleted only when Undo went unused, in any order of taps", async () => {
  for (const hostFails of [false, true]) {
    for (const order of ORDERS) {
      const { world, act } = closeTopic(hostFails);
      order.forEach(act);
      await vi.waitFor(() => expect(world.hidden).toBe(false));
      const undone = order[0] === "undo";
      expect({ order, hostFails, ...world }).toEqual({
        order,
        hostFails,
        // Not hidden: the host still has it after an Undo and after a delete that failed.
        hidden: false,
        onHost: undone || hostFails,
        errors: !undone && hostFails ? 1 : 0,
        reopened: undone ? 1 : 0,
      });
    }
  }
});
