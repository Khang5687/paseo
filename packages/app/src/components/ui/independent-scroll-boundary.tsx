import { createContext, useContext, useEffect, useMemo, useRef, type ReactElement } from "react";
import { Platform } from "react-native";
import { Gesture, GestureDetector, type GestureType } from "react-native-gesture-handler";
import { useAttachSheetContentDrag } from "./bottom-sheet-scope";

const IndependentScrollGestureContext = createContext<ReturnType<typeof Gesture.Native> | null>(
  null,
);

/** The native scroll gesture of the enclosing boundary, for gestures that must not cancel it. */
export function useIndependentScrollGesture(): ReturnType<typeof Gesture.Native> | null {
  return useContext(IndependentScrollGestureContext);
}

/**
 * Keeps a parent pan from interrupting an Android scroll and lets the list receive ACTION_UP
 * for the fling. With activation on start, child taps must join the native scroll gesture.
 * When activation waits for the scroll view to intercept a drag, ordinary pressables receive taps.
 *
 * An iPhone scrolls the inner list by itself, but at its first line it gives a drag down to the
 * sheet around it. With `holdsSheet` the sheet waits for this scroll, so it stays where it is.
 */
export function IndependentScrollBoundary({
  children,
  activateOnStart = true,
  holdsSheet = false,
}: {
  children: ReactElement;
  activateOnStart?: boolean;
  holdsSheet?: boolean;
}) {
  const attachToSheet = useAttachSheetContentDrag();
  const holdsIosSheet = Platform.OS === "ios" && holdsSheet && attachToSheet !== undefined;
  const gestureRef = useRef<GestureType | undefined>(undefined);
  const nativeScrollGesture = useMemo(
    () =>
      Gesture.Native()
        .shouldActivateOnStart(activateOnStart)
        .shouldCancelWhenOutside(false)
        .disallowInterruption(true)
        .withRef(gestureRef),
    [activateOnStart],
  );
  useEffect(
    () => (holdsIosSheet ? attachToSheet(gestureRef) : undefined),
    [attachToSheet, holdsIosSheet],
  );

  if (Platform.OS !== "android" && !holdsIosSheet) {
    return children;
  }

  return (
    <IndependentScrollGestureContext.Provider value={nativeScrollGesture}>
      <GestureDetector gesture={nativeScrollGesture}>{children}</GestureDetector>
    </IndependentScrollGestureContext.Provider>
  );
}
