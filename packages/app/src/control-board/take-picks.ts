import { takePicks as takePicksNow, type PickToTake } from "@/questions/take-picks";
import { afterTyping } from "./answer-typing";

/** The cards fold, so an answer box with the cursor in it loses it first. */
export function takePicks(picks: readonly PickToTake[]): void {
  afterTyping(() => takePicksNow(picks));
}
