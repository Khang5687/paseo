import { useState } from "react";
import { useAnimatedReaction } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useKeyboardShift } from "@/keyboard/shift";

/**
 * Whether the soft keyboard is up, at its boundaries and never per frame. `layoutShift` stays up
 * until a closing keyboard is gone, so a split never comes back into a keyboard still on screen.
 */
export function useKeyboardOpen(): boolean {
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const { layoutShift } = useKeyboardShift();
  useAnimatedReaction(
    () => layoutShift.value > 0,
    (shown, previous) => {
      if (shown !== previous) scheduleOnRN(setKeyboardOpen, shown);
    },
    [layoutShift],
  );
  return keyboardOpen;
}
