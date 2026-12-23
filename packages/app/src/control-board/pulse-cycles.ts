import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { getIndicatorSteps } from "@/components/indicator-motion/steps";

// The board's two pulses (docs/control-board.md, "Left open for hours"). They run until the owner
// touches the board, so the platform's animation engine carries them: see docs/running-indicators.md.

/** Holds each opacity in turn for an even share of the period, then starts again. */
export interface PulseCycle {
  periodMs: number;
  opacities: readonly number[];
}

const LIT = 1;
const DIM = 0.32;

/** The Need you lamp from a new ask until a touch: a second a beat, two with reduce motion. */
export const FLASH: PulseCycle = { periodMs: 1000, opacities: [LIT, DIM] };
export const SLOW_FLASH: PulseCycle = { periodMs: 2000, opacities: [LIT, DIM] };

const BREATH_MS = 7200;
const BREATH_LOW = 0.45;
// Half the indicators' frame rate: 15 a second still reads as smooth over so slow a breath.
const BREATH_STEPS = getIndicatorSteps(BREATH_MS) / 2;

/** The settled alert's edge: 3.6 s up to full and 3.6 s back. */
export const BREATH: PulseCycle = {
  periodMs: BREATH_MS,
  opacities: Array.from(
    { length: BREATH_STEPS },
    (_, step) =>
      BREATH_LOW + ((1 - BREATH_LOW) * (1 - Math.cos((2 * Math.PI * step) / BREATH_STEPS))) / 2,
  ),
};

export interface PulseProps {
  /** Null keeps the children steady at full strength. */
  cycle: PulseCycle | null;
  children: ReactNode;
  /** Plain values only: Unistyles styles do not go on an animated view. */
  style?: StyleProp<ViewStyle>;
  pointerEvents?: "none";
  testID?: string;
}
