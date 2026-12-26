import { useEffect, useRef, type RefObject } from "react";
import type { View } from "react-native";
import { useAnimatedReaction } from "react-native-reanimated";
import type { ClosingOverlayInput } from "./closing-overlay-mark";
import { isMobilePanelOverlayInteractive } from "./model";

const MARK = "data-overlay-closing";

/**
 * In a browser a child with `pointerEvents="auto"`, or inside a `box-none` view, takes taps under a
 * host that takes none. A sidebar that slides away would then open what passes under the finger. The
 * returned ref goes on the host: while the overlay takes no touches, nothing in it does.
 *
 * The rule has a mark of its own. One that looked at the host's inline style would make every inline
 * style change in the app, such as each frame of a slide, restyle everything below that element.
 */
export function useClosingOverlayMark({
  dockedShared,
  motionState,
  panel,
}: ClosingOverlayInput): RefObject<View | null> {
  const hostRef = useRef<View>(null);
  useEffect(installClosingOverlayRule, []);
  useAnimatedReaction(
    () => dockedShared.value || isMobilePanelOverlayInteractive(motionState.value, panel),
    (isInteractive) => {
      const host = hostRef.current as unknown as HTMLElement | null;
      host?.toggleAttribute(MARK, !isInteractive);
    },
    [dockedShared, motionState, panel],
  );
  return hostRef;
}

function installClosingOverlayRule(): void {
  const id = "paseo-closing-overlay";
  if (document.getElementById(id)) return;
  const style = document.createElement("style");
  style.id = id;
  // Twice the attribute, to outweigh the `!important` classes of React Native Web.
  style.textContent = `[${MARK}][${MARK}] * { pointer-events: none !important; }`;
  document.head.append(style);
}
