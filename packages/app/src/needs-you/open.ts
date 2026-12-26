import { useEffect } from "react";
import { create } from "zustand";
import { useVisitStore } from "@/navigation/visit-history/store";
import { navigateToRootPage } from "@/navigation/workspace-route-navigation";
import {
  navigateToWorkspace,
  type NavigateToWorkspaceInput,
} from "@/stores/navigation-active-workspace-store";
import { usePanelStore } from "@/stores/panel-store";
import { buildNeedsYouRoute } from "@/utils/host-routes";

/**
 * How far down Needs you he was. The page renders nothing behind another screen, and a chat opened
 * from it takes it off the stack, so its place lives here. In memory only.
 */
let scrollPlace = 0;

export function rememberNeedsYouScroll(y: number): void {
  scrollPlace = Math.max(0, y);
}

export function getNeedsYouScroll(): number {
  return scrollPlace;
}

/**
 * The chat the page opened last: that chat offers the way back. Cleared when the page shows, so
 * the chat under it does not send Android's Back here again, and he can leave the app.
 */
export const useNeedsYouLeftFor = create<{ leftFor: string | null }>(() => ({ leftFor: null }));

export function useForgetNeedsYouLeftFor(): void {
  useEffect(() => useNeedsYouLeftFor.setState({ leftFor: null }), []);
}

const isNeedsYouShown = () => useVisitStore.getState().current?.kind === "needs-you";

/** Opens a chat from a card. The cards stand in other places too; there nothing is noted. */
export function openChatFromCard(input: NavigateToWorkspaceInput): void {
  if (isNeedsYouShown()) {
    useNeedsYouLeftFor.setState({ leftFor: `${input.serverId}:${input.workspaceId}` });
  }
  navigateToWorkspace(input);
}

/** Back to Needs you, where he left it. */
export function returnToNeedsYou(): void {
  navigateToRootPage("needs-you", buildNeedsYouRoute());
}

/**
 * Every Needs you button uses it: the page starts at the chat that waits longest, and a chat list
 * open over the page closes. On the page itself it only closes the list, so the kept place stays
 * the one he sees.
 */
export function openNeedsYou(): void {
  usePanelStore.getState().showMobileAgent();
  if (isNeedsYouShown()) return;
  scrollPlace = 0;
  returnToNeedsYou();
}
