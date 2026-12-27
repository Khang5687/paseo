import { useEffect, useState } from "react";
import { leaveApp, systemBackPress } from "@/components/ui/isolated-bottom-sheet-modal/back-press";
import { goBack } from "./go";
import { useVisitStore } from "./store";

/**
 * Every Back in a place goes to an earlier place, never by popping the stack: what lies under a
 * place would count as a new one, and Back would go round for ever. A page that is no place
 * (Settings, New) leaves the press to the navigator.
 */
function backToLastPlace(): boolean {
  if (!useVisitStore.getState().current) return false;
  if (!goBack()) leaveApp();
  return true;
}

/**
 * Android's Back goes to the last place he was in, and leaves the app when there is none. Mounted
 * once, before every screen and outside what remounts with the theme.
 */
export function AndroidBackToLastPlace(): null {
  // The newest listener takes the press. The navigator listens from the app's first effects, so
  // this one waits a render; a sheet, the sidebar or a page's own step listens later than both.
  const [isNavigatorListening, setNavigatorListening] = useState(false);
  useEffect(() => setNavigatorListening(true), []);
  useEffect(
    () => (isNavigatorListening ? systemBackPress.subscribe(backToLastPlace) : undefined),
    [isNavigatorListening],
  );
  return null;
}
