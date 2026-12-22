import { useEffect } from "react";
import { useAndroidBack } from "@/components/picture-stage";
import { useOverlayRegistration } from "@/keyboard";
import { useCurrentOverlayLayer } from "@/lib/overlay-root";
import { onSceneEscape } from "./scene-store";

const KEYS = ["Escape"] as const;

/**
 * Android's Back and Escape make the full street smaller before anything else on the board. The
 * page has the keyboard once he touched the street, so its own Escape comes here too.
 */
export function useLeaveFullStreet(active: boolean, onLeave: () => void): void {
  useAndroidBack(active, onLeave);
  useEffect(() => (active ? onSceneEscape(onLeave) : undefined), [active, onLeave]);
  // Its own layer, not one above it: a menu or sheet over the street takes the key first.
  const layer = useCurrentOverlayLayer();
  useOverlayRegistration({
    keys: KEYS,
    active,
    layer,
    manageFocus: false,
    onKeyDown: (event) => {
      if (event.key !== "Escape") return false;
      event.preventDefault();
      onLeave();
      return true;
    },
  });
}
