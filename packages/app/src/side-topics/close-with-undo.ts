/**
 * Closes a topic the owner can still take back. The topic leaves the screen at once, but the host
 * deletes it only when the Undo is gone from the screen, so Undo works on every host and an app
 * that dies in between keeps the topic.
 */
export function closeWithUndo(steps: {
  setHidden: (hidden: boolean) => void;
  /** Deletes the topic on the host. */
  remove: () => Promise<void>;
  /** Shows Undo and returns its dismiss. `onGone` runs once, however the offer ends. */
  offerUndo: (input: { onUndo: () => void; onGone: () => void }) => () => void;
  onUndone: () => void;
  onFailed: (error: unknown) => void;
}): void {
  let state: "offered" | "undone" | "removing" = "offered";
  steps.setHidden(true);
  const dismiss = steps.offerUndo({
    onUndo: () => {
      if (state !== "offered") return;
      state = "undone";
      steps.setHidden(false);
      steps.onUndone();
      dismiss();
    },
    onGone: () => {
      if (state !== "offered") return;
      state = "removing";
      // Shown again only if the host still has it.
      void steps
        .remove()
        .catch(steps.onFailed)
        .finally(() => steps.setHidden(false));
    },
  });
}
