import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard } from "react-native";
import { KeyboardController, KeyboardEvents } from "react-native-keyboard-controller";

/** After the keyboard is gone, the views around the editor take a frame or two to grow back. */
const GROW_BACK_MS = 100;
/** The focus Android hands on (below) reaches JS this much later at most. */
const FOCUS_HANDED_ON_MS = 150;

/**
 * The keyboard of the editor's own boxes: a pin's note or the Text tool's words. `box` names the
 * open one, null while none is.
 *
 * - **It leaves with its box.** When Android removes an input that has the focus, it gives the focus
 *   to the first input in the window, and the keyboard stays up for it: the message box hidden under
 *   an editor that fills part of a screen. So whenever the editor closes a box, or opens over
 *   someone else's keyboard, the keyboard goes and whoever holds the focus loses it. A box that gave
 *   up the focus by itself (`onGaveUpFocus`) is left alone: the owner tapped another input, such as
 *   the answer beside the editor, and is typing there.
 * - **`holding`** is true from the moment a box opens until its keyboard is gone and the space
 *   around the editor is back, so the photo can keep its size meanwhile (`heldArea`).
 */
export function useBoxKeyboard(box: string | null): {
  holding: boolean;
  onGaveUpFocus: () => void;
} {
  const gaveUpFocus = useRef(false);
  useEffect(() => {
    if (box !== null) {
      gaveUpFocus.current = false;
      return;
    }
    if (gaveUpFocus.current) return;
    closeKeyboard();
    const again = setTimeout(closeKeyboard, FOCUS_HANDED_ON_MS);
    return () => clearTimeout(again);
  }, [box]);

  const open = box !== null;
  const [lingering, setLingering] = useState(false);
  useEffect(() => {
    if (open) {
      setLingering(true);
      return;
    }
    let grown: ReturnType<typeof setTimeout> | undefined;
    const letGo = () => {
      grown = setTimeout(() => setLingering(false), GROW_BACK_MS);
    };
    if (!KeyboardController.isVisible()) {
      letGo();
      return () => clearTimeout(grown);
    }
    const hidden = KeyboardEvents.addListener("keyboardDidHide", letGo);
    return () => {
      hidden.remove();
      clearTimeout(grown);
    };
  }, [open]);

  const onGaveUpFocus = useCallback(() => {
    gaveUpFocus.current = true;
  }, []);
  return { holding: open || lingering, onGaveUpFocus };
}

/** React Native blurs the input it knows is focused; the controller closes for any native input. */
function closeKeyboard(): void {
  Keyboard.dismiss();
  void KeyboardController.dismiss();
}
