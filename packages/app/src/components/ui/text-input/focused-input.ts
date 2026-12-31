import type { View } from "react-native";
// eslint-disable-next-line no-restricted-imports -- Reads which box is typed in; it does not render one.
import { TextInput } from "react-native";
import { isWeb } from "@/constants/platform";

/** The text box that has the cursor. React Native Web has it under React Native's old id name. */
export function focusedTextInput(): View | null {
  const { State } = TextInput;
  const input: unknown = isWeb ? State.currentlyFocusedField() : State.currentlyFocusedInput();
  return (input as View | undefined) ?? null;
}
