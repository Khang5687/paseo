import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ScrollView } from "react-native";
import { KeyboardEvents } from "react-native-keyboard-controller";

/**
 * Brings the first pills of the row above the message box back into view. The row never moves
 * under his finger, and while the keyboard moves the row it waits until that is done: Send closes
 * the keyboard on a phone, so both come from the same tap.
 */
export function usePillRowStart() {
  const scrollRef = useRef<ScrollView>(null);
  const isTouched = useRef(false);
  const isKeyboardMoving = useRef(false);
  const waitsForKeyboard = useRef(false);

  const scrollToStart = useCallback(() => {
    waitsForKeyboard.current = false;
    if (!isTouched.current) scrollRef.current?.scrollTo({ x: 0, animated: false });
  }, []);
  const showStart = useCallback(() => {
    if (isKeyboardMoving.current) waitsForKeyboard.current = true;
    else scrollToStart();
  }, [scrollToStart]);

  useEffect(() => {
    const starts = () => {
      isKeyboardMoving.current = true;
    };
    const ends = () => {
      isKeyboardMoving.current = false;
      if (waitsForKeyboard.current) scrollToStart();
    };
    const subscriptions = [
      KeyboardEvents.addListener("keyboardWillShow", starts),
      KeyboardEvents.addListener("keyboardWillHide", starts),
      KeyboardEvents.addListener("keyboardDidShow", ends),
      KeyboardEvents.addListener("keyboardDidHide", ends),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, [scrollToStart]);

  const touch = useMemo(() => {
    const down = () => {
      isTouched.current = true;
    };
    const up = () => {
      isTouched.current = false;
    };
    // Android cancels the touch where the row starts to scroll with it; the drag says the rest.
    return {
      onTouchStart: down,
      onTouchEnd: up,
      onTouchCancel: up,
      onScrollBeginDrag: down,
      onScrollEndDrag: up,
    };
  }, []);
  return { scrollRef, showStart, touch };
}
