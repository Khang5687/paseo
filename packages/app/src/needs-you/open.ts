import { navigateToRootPage } from "@/navigation/workspace-route-navigation";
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

/** Back to Needs you, where he left it. */
export function returnToNeedsYou(): void {
  navigateToRootPage("needs-you", buildNeedsYouRoute());
}

/** Every Needs you button uses it: the page starts at the chat that waits longest. */
export function openNeedsYou(): void {
  scrollPlace = 0;
  returnToNeedsYou();
}
