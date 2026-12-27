import { createContext, useContext, useEffect, useMemo, useRef, type ReactElement } from "react";
import { Platform } from "react-native";
import { Gesture, GestureDetector, type GestureType } from "react-native-gesture-handler";
import { useAttachSheetContentDrag } from "./bottom-sheet-scope";

const IndependentScrollGestureContext = createContext<ReturnType<typeof Gesture.Native> | null>(
  null,
);

/** Points the finger goes down before the drag is ours; an iPhone starts a scroll at about ten. */
const DRAG_DOWN_START = 8;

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
 * moves the sheet. Without it, an Android scroll that waits to intercept loses a slanted drag: the
 * sheet's pan counts the distance in every direction, the scroll view only up and down.
 *
 * On an iPhone the scroll view gives up a drag down at its first line, so waiting for the scroll is
 * not enough there. The sheet waits for a drag down of our own instead, which does nothing else.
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
  const holdsWithDrag = Platform.OS === "ios" && waits;
  const heldBy = useRef<GestureType | undefined>(undefined);
  const nativeScrollGesture = useMemo(
    () =>
      Gesture.Native()
        .shouldActivateOnStart(activateOnStart)
        .shouldCancelWhenOutside(false)
        .disallowInterruption(true),
    [activateOnStart],
  );
  const gesture = useMemo(() => {
    if (!holdsWithDrag) return nativeScrollGesture.withRef(heldBy);
    // It does not give up on a drag up: a finger that turns around would then move the sheet.
    const dragDown = Gesture.Pan().activeOffsetY(DRAG_DOWN_START).withRef(heldBy);
    return Gesture.Simultaneous(nativeScrollGesture, dragDown);
  }, [holdsWithDrag, nativeScrollGesture]);
  useEffect(() => (waits ? attachToSheet(heldBy) : undefined), [attachToSheet, waits]);

  if (Platform.OS !== "android" && !holdsWithDrag) {
    return children;
  }

  return (
    <IndependentScrollGestureContext.Provider value={nativeScrollGesture}>
      <GestureDetector gesture={gesture}>{children}</GestureDetector>
    </IndependentScrollGestureContext.Provider>
  );
}
