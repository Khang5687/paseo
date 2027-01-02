import { useCallback, useRef } from "react";
import type { GestureResponderEvent } from "react-native";
import { isNative } from "@/constants/platform";

/** A press this long is one that selects. Android selects a word after 400 ms. */
export const HOLD_MS = 300;

/**
 * Press handlers for selectable text that also answers a tap. React Native calls `onPress` after a
 * hold of any length, so a hold that selected a word would also count as the tap: on a phone it
 * opened the address under the finger and the selection was lost with the chat. In a browser a drag
 * that selects ends in a click.
 */
export function useTextTap(onTap: () => void) {
  const pressedAt = useRef(0);
  const onPressIn = useCallback((event: GestureResponderEvent) => {
    pressedAt.current = event.nativeEvent.timestamp;
  }, []);
  const onPress = useCallback(
    (event: GestureResponderEvent) => {
      if (isNative) {
        if (event.nativeEvent.timestamp - pressedAt.current >= HOLD_MS) return;
      } else if (window.getSelection()?.toString()) return;
      onTap();
    },
    [onTap],
  );
  return { onPressIn: isNative ? onPressIn : undefined, onPress };
}
