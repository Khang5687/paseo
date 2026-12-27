import { useEffect } from "react";
import { useAndroidBack } from "@/components/picture-stage";
import { useOverlayRegistration } from "@/keyboard";
import { useCurrentOverlayLayer } from "@/lib/overlay-root";
import { onSceneEscape } from "./scene/scene-store";

const KEYS = ["Escape"] as const;

/**
 * Android's Back and Escape undo what covers the board (its settings, the full street) before Back
 * leaves it. The street's page has the keyboard once he touched it, so its own Escape comes here
 * too.
 */
export function useStepBack(active: boolean, onStepBack: () => void): void {
  useAndroidBack(active, onStepBack);
  useEffect(() => (active ? onSceneEscape(onStepBack) : undefined), [active, onStepBack]);
  // Its own layer, not one above it: a menu or sheet over the board takes the key first.
  const layer = useCurrentOverlayLayer();
  useOverlayRegistration({
    keys: KEYS,
    active,
    layer,
    manageFocus: false,
    onKeyDown: (event) => {
      if (event.key !== "Escape") return false;
      event.preventDefault();
      onStepBack();
      return true;
    },
  });
}
