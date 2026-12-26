import { flushSync } from "react-dom";

/** Puts `update` on screen before the browser hands over the next key. */
export function drawNow(update: () => void): void {
  flushSync(update);
}
