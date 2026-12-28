import { flushSync } from "react-dom";
import { leadLoops } from "./loop.web";

/**
 * Commits a step of the words in one change of the page with the indicators' step, so the window is
 * drawn once for both. Left to its own clock the browser turns the indicators over in the frame
 * after a step's start, and the words, which React has to render first, come one frame later.
 */
export function stepTogether(change: () => void): void {
  leadLoops();
  flushSync(change);
}
