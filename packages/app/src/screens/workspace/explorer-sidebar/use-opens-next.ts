import { useEffect, useState } from "react";
import { useScheduleAfterCalm } from "@/mobile-panels/after-calm";
import { useSubscribeToWorkspaceSwitchActivity } from "@/mobile-panels/switch-cover";
import { usePanelStore } from "@/stores/panel-store";

let hasOpenedChat = false;

export const OPENS_NEXT_DELAY_MS = 1000;

/**
 * Whether the closed drawer of a workspace keeps its content ready. It follows the workspace a
 * moment later, and not while the chat list is open or a chat opens: building that content or
 * letting it go must not fall into his tap.
 */
export function useOpensNext(canOpen: boolean): boolean {
  const [opensNext, setOpensNext] = useState(false);
  const scheduleAfterCalm = useScheduleAfterCalm();
  const [isFirst, setIsFirst] = useState(!hasOpenedChat);
  const subscribeSwitch = useSubscribeToWorkspaceSwitchActivity();
  useEffect(
    () =>
      subscribeSwitch(() => {
        hasOpenedChat = true;
        setIsFirst(false);
      }),
    [subscribeSwitch],
  );
  useEffect(
    () =>
      usePanelStore.subscribe((state) => {
        if (state.mobilePanel.target === "agent-list") setOpensNext(false);
      }),
    [],
  );
  useEffect(() => {
    if (opensNext === canOpen || isFirst) return;
    return scheduleAfterCalm(OPENS_NEXT_DELAY_MS, () => setOpensNext(canOpen));
  }, [canOpen, isFirst, opensNext, scheduleAfterCalm]);
  return opensNext;
}
