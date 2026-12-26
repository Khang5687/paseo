import { memo } from "react";
import { Animated } from "react-native";
import { useIndicatorMotion } from "@/components/indicator-motion";
import { sharedIndicatorClock, useRunningClock } from "@/components/indicator-motion/clock";
import { BLINK_OPACITIES, BLINK_PERIOD_MS, BLINK_STEPS, type StatusBlinkProps } from "./cycle";

// One blink for every dot in the app, on the status rings' clock.
const blinking = {
  opacity: sharedIndicatorClock.cycle(BLINK_PERIOD_MS, { steps: BLINK_STEPS }).interpolate({
    inputRange: BLINK_OPACITIES.map((_, step) => (step * BLINK_PERIOD_MS) / BLINK_STEPS),
    outputRange: BLINK_OPACITIES,
  }),
};

/** Native blink. The native animation driver fades the dot; see `clock.ts`. */
export const StatusBlink = memo(function StatusBlink({ children, testID }: StatusBlinkProps) {
  const motion = useIndicatorMotion();
  useRunningClock(sharedIndicatorClock, motion === "moving");

  return (
    <Animated.View style={motion !== "resting" && blinking} testID={testID}>
      {children}
    </Animated.View>
  );
});
