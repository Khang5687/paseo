import { useMemo, type ReactNode } from "react";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { KeyboardShiftContext, KeyboardTargetShiftContext, useKeyboardShift } from "./context";

/**
 * A region that ignores the keyboard because the layout around it already shrinks for it
 * (`KeyboardRoom`). A composer lifts itself by the whole keyboard on the assumption that it sits at
 * the window's bottom; inside a half of the screen that lift would push it out of the half.
 */
export function KeyboardStillRegion({ children }: { children: ReactNode }) {
  const shift = useSharedValue(0);
  const layoutShift = useSharedValue(0);
  const isMoving = useSharedValue(false);
  const bottomInset = useSharedValue(0);
  const value = useMemo(
    () => ({ shift, layoutShift, isMoving, bottomInset }),
    [bottomInset, isMoving, layoutShift, shift],
  );
  return (
    <KeyboardShiftContext.Provider value={value}>
      <KeyboardTargetShiftContext.Provider value={0}>
        {children}
      </KeyboardTargetShiftContext.Provider>
    </KeyboardShiftContext.Provider>
  );
}

/**
 * The part of the keyboard that reaches above what already sits under this block. `below` is the
 * height from this block's bottom to the bottom safe area.
 */
export function KeyboardRoom({ below }: { below: number }) {
  const { layoutShift } = useKeyboardShift();
  const room = useAnimatedStyle(
    () => ({ height: Math.max(0, layoutShift.value - below) }),
    [below],
  );
  return <Animated.View style={room} />;
}
