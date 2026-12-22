import type { ReactNode } from "react";
import { getIndicatorSteps } from "@/components/indicator-motion/steps";

/** One blink: 700 ms down to faint and 700 ms back. */
export const BLINK_PERIOD_MS = 1400;
/** A whole number of indicator steps, so the blink moves on the status ring's frames. */
export const BLINK_STEPS = getIndicatorSteps(BLINK_PERIOD_MS);
const FAINT_OPACITY = 0.35;

function easeInOut(progress: number): number {
  return progress < 0.5 ? 2 * progress * progress : 1 - 2 * (1 - progress) * (1 - progress);
}

/** The dot's opacity at each step of a blink, and once more where the next one starts. */
export const BLINK_OPACITIES: number[] = Array.from({ length: BLINK_STEPS + 1 }, (_, step) => {
  const progress = step / BLINK_STEPS;
  const towardFaint = 1 - Math.abs(2 * progress - 1);
  return 1 - (1 - FAINT_OPACITY) * easeInOut(towardFaint);
});

export interface StatusBlinkProps {
  children: ReactNode;
  testID: string;
}
