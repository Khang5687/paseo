import { useEffect, useState } from "react";
import { isWeb } from "@/constants/platform";
import { subscribeNativeUserActivity } from "@/hooks/native-user-activity";
import { usePanelStore } from "@/stores/panel-store";
import { onHiddenScreensDue } from ".";

/**
 * False until the first screen is there and settled, or touched, or the drawer is asked open: a
 * screen reader and Back do that with no touch. A closed drawer waits for it.
 */
export function useIsFirstScreenDone(): boolean {
  const [isDone, setIsDone] = useState(isWeb);
  useEffect(() => {
    if (isDone) return;
    const done = () => setIsDone(true);
    const callOff = onHiddenScreensDue(done);
    const unsubscribeActivity = subscribeNativeUserActivity(done);
    const checkDrawer = () => {
      if (usePanelStore.getState().mobilePanel.target === "agent-list") done();
    };
    checkDrawer();
    const unsubscribePanels = usePanelStore.subscribe(checkDrawer);
    return () => {
      callOff();
      unsubscribeActivity();
      unsubscribePanels();
    };
  }, [isDone]);
  return isDone;
}
