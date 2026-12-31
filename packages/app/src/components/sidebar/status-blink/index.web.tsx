import { memo } from "react";
import { View } from "react-native";
import { useIndicatorMotion } from "@/components/indicator-motion";
import { type IndicatorLoop, useIndicatorLoop } from "@/components/indicator-motion/loop.web";
import { BLINK_OPACITIES, BLINK_PERIOD_MS, type StatusBlinkProps } from "./cycle";

const BLINKING: IndicatorLoop = {
  keyframes: BLINK_OPACITIES.map((opacity) => ({ opacity, easing: "step-end" })),
  durationMs: BLINK_PERIOD_MS,
  phase: "shared",
  standsAtMs: 0,
};

/** Web blink. The browser's compositor fades the dot; see `loop.web.ts`. */
export const StatusBlink = memo(function StatusBlink({ children, testID }: StatusBlinkProps) {
  const moving = useIndicatorMotion() === "moving";
  const ref = useIndicatorLoop(moving ? BLINKING : null);

  return (
    <View ref={ref} testID={testID}>
      {children}
    </View>
  );
});
