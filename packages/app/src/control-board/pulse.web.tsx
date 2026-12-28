import type { ReactElement } from "react";
import { View } from "react-native";
import { useIndicatorMotion } from "@/components/indicator-motion";
import { type IndicatorLoop, useIndicatorLoop } from "@/components/indicator-motion/loop.web";
import type { PulseCycle, PulseProps } from "./pulse-cycles";

const loopByCycle = new WeakMap<PulseCycle, IndicatorLoop>();

function loopOf(cycle: PulseCycle): IndicatorLoop {
  const known = loopByCycle.get(cycle);
  if (known) return known;
  const { periodMs, opacities } = cycle;
  const loop: IndicatorLoop = {
    keyframes: [...opacities, opacities[0]].map((opacity) => ({ opacity, easing: "step-end" })),
    durationMs: periodMs,
    phase: "shared",
    standsAtMs: (opacities.indexOf(Math.max(...opacities)) / opacities.length) * periodMs,
  };
  loopByCycle.set(cycle, loop);
  return loop;
}

/** Web pulse. The browser's compositor sets the opacity; see `indicator-motion/loop.web.ts`. */
export function Pulse({ cycle, ...rest }: PulseProps): ReactElement {
  const motion = useIndicatorMotion();
  const ref = useIndicatorLoop(cycle && motion !== "held" ? loopOf(cycle) : null);
  return <View ref={ref} {...rest} />;
}
