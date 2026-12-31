import { useContext, useMemo, useState, type ReactNode } from "react";
import { Animated as NativeAnimated } from "react-native";
import { KeyboardContext } from "react-native-keyboard-controller";
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import {
  KeyboardRawHeightContext,
  KeyboardShiftContext,
  KeyboardTargetShiftContext,
  NO_RAW_KEYBOARD,
  useKeyboardShift,
} from "./context";
import { resolveKeyboardLift } from "./policy";

function roomOver(shift: number, below: number): number {
  "worklet";
  return resolveKeyboardLift({ shift, enabled: true, bottomClearance: below, keyboardGap: 0 });
}

/** What the iOS `KeyboardTranslateView` reads: the keyboard's own values, not the shift above. */
const CLOSED_KEYBOARD = {
  height: new NativeAnimated.Value(0),
  progress: new NativeAnimated.Value(0),
};

/**
 * A region that ignores the keyboard because the layout around it already shrinks for it
 * (`KeyboardRoom`). A composer lifts itself by the whole keyboard on the assumption that it sits at
 * the window's bottom; inside a half of the screen that lift would push it out of the half.
 */
export function KeyboardStillRegion({ children }: { children: ReactNode }) {
  const shift = useSharedValue(0);
  const rawHeight = useSharedValue(0);
  const layoutShift = useSharedValue(0);
  const isMoving = useSharedValue(false);
  const bottomInset = useSharedValue(0);
  const value = useMemo(
    () => ({ shift, rawHeight, layoutShift, isMoving, bottomInset }),
    [bottomInset, isMoving, layoutShift, rawHeight, shift],
  );
  const keyboard = useContext(KeyboardContext);
  const closedKeyboard = useMemo(() => ({ ...keyboard, animated: CLOSED_KEYBOARD }), [keyboard]);
  return (
    <KeyboardContext.Provider value={closedKeyboard}>
      <KeyboardShiftContext.Provider value={value}>
        <KeyboardTargetShiftContext.Provider value={0}>
          <KeyboardRawHeightContext.Provider value={NO_RAW_KEYBOARD}>
            {children}
          </KeyboardRawHeightContext.Provider>
        </KeyboardTargetShiftContext.Provider>
      </KeyboardShiftContext.Provider>
    </KeyboardContext.Provider>
  );
}

/**
 * The part of the keyboard that reaches above what already sits under this block. `below` is the
 * height from this block's bottom to the bottom safe area.
 */
export function KeyboardRoom({ below }: { below: number }) {
  const { layoutShift } = useKeyboardShift();
  const room = useAnimatedStyle(
    () => ({ height: roomOver(layoutShift.value, below) }),
    [below, layoutShift],
  );
  return <Animated.View style={room} />;
}

/** The keyboard takes room from a block that ends in `KeyboardRoom`, given the same `below`. */
export function useKeyboardIsOver(below: number): boolean {
  const { layoutShift } = useKeyboardShift();
  const [isOver, setIsOver] = useState(false);
  useAnimatedReaction(
    () => roomOver(layoutShift.value, below) > 0,
    (now, before) => {
      if (now !== before) scheduleOnRN(setIsOver, now);
    },
    [below, layoutShift],
  );
  return isOver;
}
