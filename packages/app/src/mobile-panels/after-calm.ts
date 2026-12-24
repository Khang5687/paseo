import { useCallback } from "react";
import {
  useGetIsWorkspaceSwitchActive,
  useSubscribeToWorkspaceSwitchActivity,
} from "@/mobile-panels/switch-cover";
import { usePanelStore } from "@/stores/panel-store";

interface AfterCalmInput {
  delayMs: number;
  work: () => void;
  isSwitchActive: () => boolean;
  subscribeSwitch: (listener: () => void) => () => void;
}

/**
 * Runs `work` once the chat list has been closed, and no chat has been opening, for `delayMs`. His
 * next tap is in the open list, and the chat it opens needs the thread to itself. Returns a
 * function that drops work that has not run.
 */
export function scheduleAfterCalm(input: AfterCalmInput): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isCalm = () =>
    usePanelStore.getState().mobilePanel.target !== "agent-list" && !input.isSwitchActive();
  let wasCalm = false;
  const stop = () => {
    clearTimeout(timer);
    stopPanel();
    stopSwitch();
  };
  const update = () => {
    const nextCalm = isCalm();
    if (nextCalm === wasCalm) return;
    wasCalm = nextCalm;
    clearTimeout(timer);
    if (!nextCalm) return;
    timer = setTimeout(() => {
      stop();
      input.work();
    }, input.delayMs);
  };
  const stopPanel = usePanelStore.subscribe(update);
  const stopSwitch = input.subscribeSwitch(update);
  update();
  return stop;
}

/**
 * Returns a stable `scheduleAfterCalm`. It never subscribes the caller to the chat list or to
 * switches: a component that did would render in the tap that closes the list, before the opened
 * chat has asked the host for its messages.
 */
export function useScheduleAfterCalm(): (delayMs: number, work: () => void) => () => void {
  const isSwitchActive = useGetIsWorkspaceSwitchActive();
  const subscribeSwitch = useSubscribeToWorkspaceSwitchActivity();
  return useCallback(
    (delayMs: number, work: () => void) =>
      scheduleAfterCalm({ delayMs, work, isSwitchActive, subscribeSwitch }),
    [isSwitchActive, subscribeSwitch],
  );
}
