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
 * With `holdsSheet` the sheet around it waits for this scroll, so a drag that starts here never
 * moves the sheet. Without it, an iPhone gives a drag down at the first line to the sheet, and an
 * Android scroll that waits to intercept loses a slanted drag: the sheet's pan counts the distance
 * in every direction, the scroll view only up and down.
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
  const waits = holdsSheet && attachToSheet !== undefined;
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
  useEffect(() => (waits ? attachToSheet(gestureRef) : undefined), [attachToSheet, waits]);

  if (Platform.OS !== "android" && !(Platform.OS === "ios" && waits)) {
    return children;
  }

  return (
    <IndependentScrollGestureContext.Provider value={nativeScrollGesture}>
      <GestureDetector gesture={nativeScrollGesture}>{children}</GestureDetector>
    </IndependentScrollGestureContext.Provider>
  );
}
