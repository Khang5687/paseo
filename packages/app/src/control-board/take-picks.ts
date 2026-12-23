import { saveQuestionAnswer } from "@/questions/answer-store";
import { afterTyping } from "./answer-typing";
import type { PickToTake } from "./model";

/**
 * Takes the agent's pick on every listed question, keeping files already attached. The cards fold,
 * so an answer box with the cursor in it loses it first.
 */
export function takePicks(picks: readonly PickToTake[]): void {
  afterTyping(() => {
    for (const { serverId, agentId, questionId, files } of picks) {
      saveQuestionAnswer({
        serverId,
        agentId,
        questionId,
        answer: { pick: true, text: "", files },
      });
    }
  });
}
