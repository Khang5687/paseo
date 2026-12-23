import type { ReactElement } from "react";
import { Animated, View } from "react-native";
import { useIndicatorMotion } from "@/components/indicator-motion";
import { sharedIndicatorClock, useRunningClock } from "@/components/indicator-motion/clock";
import type { PulseCycle, PulseProps } from "./pulse-cycles";

const opacityByCycle = new WeakMap<PulseCycle, Animated.AnimatedInterpolation<number>>();

function opacityOf(cycle: PulseCycle): Animated.AnimatedInterpolation<number> {
  const known = opacityByCycle.get(cycle);
  if (known) return known;
  const { periodMs, opacities } = cycle;
  const steps = opacities.length;
  const opacity = sharedIndicatorClock.cycle(periodMs, { steps }).interpolate({
    inputRange: Array.from({ length: steps + 1 }, (_, step) => (step * periodMs) / steps),
    outputRange: [...opacities, opacities[0]],
  });
  opacityByCycle.set(cycle, opacity);
  return opacity;
}

/** Native pulse. The native animation driver sets the opacity; see `indicator-motion/clock.ts`. */
export function Pulse({ cycle, style, ...rest }: PulseProps): ReactElement {
  const motion = useIndicatorMotion();
  useRunningClock(sharedIndicatorClock, cycle !== null && motion !== "held");
  // Another view type when steady: the driver's last opacity goes with the view it was set on.
  if (!cycle) return <View style={style} {...rest} />;
  return <Animated.View style={[style, { opacity: opacityOf(cycle) }]} {...rest} />;
}
