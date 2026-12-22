import { useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";
import { useReducedMotion as useReducedMotionAtLaunch } from "react-native-reanimated";
import { useComfortPart } from "@/appearance/comfort";

// Reanimated knows the setting synchronously but only as it was at launch; React Native reports
// every later change but answers the first question asynchronously. Together they are right from
// the first render onwards.
let reducedMotionSinceLaunch: boolean | null = null;
const reducedMotionListeners = new Set<() => void>();

AccessibilityInfo.addEventListener("reduceMotionChanged", (reducedMotion) => {
  reducedMotionSinceLaunch = reducedMotion;
  for (const listener of reducedMotionListeners) listener();
});

function subscribeToReducedMotion(listener: () => void): () => void {
  reducedMotionListeners.add(listener);
  return () => reducedMotionListeners.delete(listener);
}

function getReducedMotionSinceLaunch(): boolean | null {
  return reducedMotionSinceLaunch;
}

/**
 * The app's one reduced-motion rule: the system asks for it, or the Comfort switch does. Read it
 * here, not from Reanimated, whose own hook never changes after launch. Animations that take
 * `ReduceMotion.System` follow the same rule through `AppearanceProvider`.
 */
export function useReducedMotion(): boolean {
  const atLaunch = useReducedMotionAtLaunch();
  const sinceLaunch = useSyncExternalStore(
    subscribeToReducedMotion,
    getReducedMotionSinceLaunch,
    getReducedMotionSinceLaunch,
  );
  const comfort = useComfortPart("lessMotion");
  return comfort || (sinceLaunch ?? atLaunch);
}
