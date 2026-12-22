import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useSkinArtHidden } from "@/skins/art-hidden";
import { selectWindowTinted, useWarmTintStore, WARM_TINT_COLOR } from "./store";
import type { ModalShownRef } from "./layer";

const TINT_STYLE: CSSProperties = {
  position: "fixed",
  inset: 0,
  // Dialogs and menus are plain elements in the body, so one layer above them all covers them.
  zIndex: 2147483647,
  pointerEvents: "none",
  backgroundColor: WARM_TINT_COLOR,
};

export function RootWarmTint() {
  const tinted = useWarmTintStore((state) => selectWindowTinted(state, null));
  // A screenshot with a plain background shows the app's own colours.
  const plainCapture = useSkinArtHidden();
  if (!tinted || plainCapture) return null;
  return createPortal(
    <div aria-hidden data-testid="warm-tint" style={TINT_STYLE} />,
    document.body,
  );
}

/** A browser modal has no window of its own; the root layer covers it. */
export function ModalWarmTint(_props: { shownRef: ModalShownRef }): null {
  return null;
}
