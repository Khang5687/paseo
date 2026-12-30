import { useMemo } from "react";
import type { GestureResponderEvent } from "react-native";
import * as Haptics from "expo-haptics";
import { isNative } from "@/constants/platform";
import { supportsTouchHaptics } from "@/constants/touch-timing";
import { useStableEvent } from "@/hooks/use-stable-event";
import type { SendTapHandlers } from "./use-send-tap-guard";

type SendPressHandler = (event: GestureResponderEvent) => void;

/**
 * A tap and a hold on Send, with one `guard` against the second half of a double tap. A hold gives
 * a short buzz when it does something else than a tap (`holdDiffers`).
 */
export function useSendPresses({
  guard,
  holdDiffers,
  onTap,
  onHold,
}: {
  guard?: SendTapHandlers;
  holdDiffers: boolean;
  onTap: SendPressHandler;
  onHold: SendPressHandler;
}): { onPress: SendPressHandler; onLongPress: SendPressHandler } {
  const handleLongPress = useStableEvent((event: GestureResponderEvent) => {
    if (guard?.allowsSend() === false) return;
    if (holdDiffers && supportsTouchHaptics) {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    }
    guard?.sentByLongPress();
    onHold(event);
  });

  // The button only. Enter leaves no finger over the button that takes the place of Send.
  const handlePress = useMemo(() => {
    const press = (event: GestureResponderEvent) => {
      if (guard?.allowsSend() === false) return;
      guard?.sent();
      onTap(event);
    };
    // A phone's keyboard may put words back in the box between the two taps of a double tap.
    return isNative && guard ? guard.guardPress(press) : press;
  }, [guard, onTap]);

  return useMemo(
    () => ({ onPress: handlePress, onLongPress: handleLongPress }),
    [handleLongPress, handlePress],
  );
}
