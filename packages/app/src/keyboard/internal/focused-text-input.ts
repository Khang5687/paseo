// oxlint-disable-next-line no-restricted-imports -- Keyboard boundary reads focus state; it does not render an input.
import { TextInput } from "react-native";
import { hasRegisteredFocusedTextInput } from "./native-focused-input";

export { registerFocusedTextInput } from "./native-focused-input";

/** Takes the keyboard from the text the user types in, for a key that gives it to something else. */
export function blurFocusedTextInput(): void {
  TextInput.State?.currentlyFocusedInput?.()?.blur();
}

export function hasFocusedTextInput(): boolean {
  return (
    hasRegisteredFocusedTextInput() || (TextInput.State?.currentlyFocusedInput?.() ?? null) !== null
  );
}
