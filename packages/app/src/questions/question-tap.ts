import { createContext, useMemo } from "react";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { isQuestionHeld } from "@getpaseo/protocol/question-hold";
import { useSessionStore } from "@/stores/session-store";
import { answerKey } from "./answer-store";
import { getQuestionsOnTheWay } from "./on-the-way";
import { openQuestionPanelAt } from "./question-panel";
import { findTappedQuestion } from "./tapped-question";

/**
 * Takes a tap on a reply's text: the text as drawn, up to and with the tapped line. The stream view
 * provides it; a reply shown anywhere else opens nothing.
 */
export type TapReplyText = (textThroughLine: string) => void;

export const TapReplyTextContext = createContext<TapReplyText | null>(null);

/** The questions with a card he can answer: not on hold, and no answer on its way. */
function listCards(serverId: string, agentId: string): AgentOpenQuestion[] {
  const session = useSessionStore.getState().sessions[serverId];
  const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
  const onTheWay = getQuestionsOnTheWay();
  return (agent?.openQuestions ?? []).filter(
    (question) =>
      !isQuestionHeld(question) && !onTheWay.has(answerKey(serverId, agentId, question.id)),
  );
}

/** A tap on an open question in the chat opens its card (owner decision Q707). */
export function useTapReplyText(serverId: string, agentId: string): TapReplyText {
  return useMemo(
    () => (textThroughLine) => {
      const question = findTappedQuestion(textThroughLine, listCards(serverId, agentId));
      if (question) openQuestionPanelAt({ serverId, agentId }, question.id);
    },
    [agentId, serverId],
  );
}
