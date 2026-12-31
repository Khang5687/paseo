/** The answer box typed in, as far as the gate needs it. */
export interface TypedBox {
  isFocused: () => boolean;
  blur: () => void;
}

/**
 * Holds back what takes an answer box off the screen until the box has let go of the keyboard.
 * Android gives the focus of a box removed with it to the next box on screen. Beside a chat that
 * is the chat's message box, which then gets the words the owner types next.
 */
export function createTypingGate() {
  let typedIn: TypedBox | null = null;
  let waiting: (() => void) | null = null;
  return {
    enter(box: TypedBox): void {
      typedIn = box;
    },
    /** The box reported that it lost the focus, or it is gone. */
    leave(box: TypedBox): void {
      if (typedIn !== box) return;
      typedIn = null;
      const action = waiting;
      waiting = null;
      action?.();
    },
    /** Runs `action` at once when no box is typed in, else once the box has let go. */
    after(action: () => void): void {
      if (!typedIn?.isFocused()) {
        action();
        return;
      }
      waiting = action;
      typedIn.blur();
    },
  };
}
