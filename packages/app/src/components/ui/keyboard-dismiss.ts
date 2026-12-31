import { useEffect } from "react";
import { Keyboard } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";

export function useDismissKeyboardOnOpen(isOpen: boolean, enabled = true) {
  useEffect(() => {
    if (!enabled || !isOpen) return;

    closeKeyboard();
    const frame = requestAnimationFrame(closeKeyboard);
    const timer = setTimeout(closeKeyboard, 150);

    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [enabled, isOpen]);
}

/**
 * React Native blurs the input it knows is focused; the controller closes for any native input.
 * Both are needed: on Android a tap on selectable chat text moves the focus there first, so React
 * Native knows of no input and its dismiss does nothing while the keyboard stays up.
 */
export function closeKeyboard(): void {
  Keyboard.dismiss();
  void KeyboardController.dismiss();
}
