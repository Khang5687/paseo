import { useEffect, useMemo, useRef, type ReactNode } from "react";
import type { View, ViewProps } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { KeyboardTranslationContext, useKeyboardShift } from "./context";
import { useKeyboardTranslationScope } from "./measure";
import { resolveKeyboardLift } from "./policy";

interface KeyboardTranslateViewProps extends ViewProps {
  children: ReactNode;
  enabled?: boolean;
  /** Space below the view's resting position that the keyboard may fill before the view moves. */
  bottomClearance?: number;
  /** Part of this view's own bottom that the open keyboard lies over instead of lifting it. */
  covered?: number;
  /**
   * Distance the view rises beyond the keyboard's overlap of the safe area, so content
   * resting on the safe-area boundary keeps this gap above the open keyboard.
   */
  keyboardGap?: number;
}

/** The cursor moved to another box and the keyboard stays, so nothing else carries this motion. */
const COVER_GLIDE = { duration: 200, easing: Easing.out(Easing.cubic) };

export function KeyboardTranslateView({
  children,
  enabled = true,
  bottomClearance = 0,
  covered = 0,
  keyboardGap = 0,
  style,
  ...props
}: KeyboardTranslateViewProps) {
  const { shift } = useKeyboardShift();
  const frameRef = useRef<View>(null);
  const translation = useMemo(
    () => ({ enabled, bottomClearance: bottomClearance + covered, keyboardGap }),
    [bottomClearance, covered, enabled, keyboardGap],
  );
  const scope = useKeyboardTranslationScope(frameRef, translation);
  const coveredNow = useSharedValue(covered);
  useEffect(() => {
    // Under a closed keyboard the change shows nothing; it has to be there before the keyboard rises.
    coveredNow.value = shift.value > 0 ? withTiming(covered, COVER_GLIDE) : covered;
  }, [covered, coveredNow, shift]);
  const keyboardStyle = useAnimatedStyle(
    () => ({
      transform: [
        {
          translateY: -resolveKeyboardLift({
            shift: shift.value,
            enabled,
            bottomClearance: bottomClearance + coveredNow.value,
            keyboardGap,
          }),
        },
      ],
    }),
    [bottomClearance, coveredNow, enabled, keyboardGap, shift],
  );

  return (
    <Animated.View ref={frameRef} style={[style, keyboardStyle]} {...props}>
      <KeyboardTranslationContext.Provider value={scope}>
        {children}
      </KeyboardTranslationContext.Provider>
    </Animated.View>
  );
}
