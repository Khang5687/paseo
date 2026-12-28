import { useEffect } from "react";
import { getIsElectronMac } from "@/constants/platform";
import { listenToDesktopEvent } from "@/desktop/electron/events";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import { setAppBehind } from "./state";

const BEHIND_ATTRIBUTE = "data-app-behind";

// react-native-web's ActivityIndicator turns by a CSS animation, which `loop.web.ts` does not run.
// Only spinners: any other CSS animation ends, and one that stood still would leave its element
// half shown.
function ensureStillSpinnerStyle(): void {
  if (document.getElementById(BEHIND_ATTRIBUTE)) return;
  const style = document.createElement("style");
  style.id = BEHIND_ATTRIBUTE;
  style.textContent = `:root[${BEHIND_ATTRIBUTE}] [role="progressbar"] * { animation-play-state: paused; }`;
  document.head.appendChild(style);
}

function showInFront(inFront: boolean): void {
  document.documentElement.toggleAttribute(BEHIND_ATTRIBUTE, !inFront);
  setAppBehind(!inFront);
}

/** Follows whether this app or another Mac app is in front. */
export function AppBehindListener() {
  useEffect(() => {
    if (!getIsElectronMac()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    ensureStillSpinnerStyle();
    const follow = async () => {
      let told = false;
      const dispose = await listenToDesktopEvent<boolean>("app-in-front", (inFront) => {
        told = true;
        showInFront(inFront);
      });
      if (disposed) {
        dispose();
        return;
      }
      unlisten = dispose;
      // The page can load, or load again, while another app is in front.
      const inFront = await invokeDesktopCommand<boolean>("desktop_is_app_in_front");
      if (!told && !disposed) showInFront(inFront);
    };
    follow().catch((error: unknown) => {
      console.warn("[AppBehindListener] Could not follow which app is in front", error);
    });
    return () => {
      disposed = true;
      unlisten?.();
      showInFront(true);
    };
  }, []);
  return null;
}
