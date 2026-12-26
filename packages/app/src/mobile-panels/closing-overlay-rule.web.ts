const STYLE_ID = "paseo-closing-overlay";

/**
 * In a browser a child with `pointerEvents="auto"`, or inside a `box-none` view, takes taps under a
 * host that takes none. A sidebar that slides away would then open what passes under the finger. The
 * attributes in the selector outweigh the `!important` classes of React Native Web.
 */
export function installClosingOverlayRule(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `[id*="-gesture-host-"][style*="pointer-events: none"] * { pointer-events: none !important; }`;
  document.head.append(style);
}
