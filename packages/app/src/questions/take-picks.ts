import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { answerOnCard, hasUnsentAnswer } from "./answer-message";
import {
  answerKey,
  foldAnsweredCards,
  questionAnswerScopeKey,
  saveQuestionAnswer,
  useQuestionAnswerStore,
} from "./answer-store";

/** What All picks takes: the agent's pick on one question. */
export interface PickToTake {
  serverId: string;
  agentId: string;
  question: AgentOpenQuestion;
}

function answerNow({ serverId, agentId, question }: PickToTake): AgentQuestionAnswer | undefined {
  const { answers, typing } = useQuestionAnswerStore.getState();
  return answerOnCard(
    question,
    answers[questionAnswerScopeKey(serverId, agentId)]?.[question.id],
    answerKey(serverId, agentId, question.id) in typing,
  );
}

/**
 * The questions of one agent All picks answers. What the owner did himself stays: an answer, words
 * he has not finished, and words he sent the agent that it has yet to answer. A question with no
 * pick waits for his own words.
 */
export function listAgentPicks(
  { serverId, agentId }: { serverId: string; agentId: string },
  questions: readonly AgentOpenQuestion[],
  answerFor: (question: AgentOpenQuestion) => AgentQuestionAnswer | undefined,
): PickToTake[] {
  return questions.flatMap((question): PickToTake[] => {
    if (!question.pick || question.reply || hasUnsentAnswer(answerFor(question))) return [];
    return [{ serverId, agentId, question }];
  });
}

/** The same over whole chats. */
export function listPicksToTake(
  chats: readonly NeedsYouChat[],
  answerFor: AnswerFor,
): PickToTake[] {
  return chats.flatMap(({ serverId, questionGroups }) =>
    questionGroups.flatMap(({ agentId, questions }) =>
      listAgentPicks({ serverId, agentId }, questions, (question) =>
        answerFor(serverId, agentId, question),
      ),
    ),
  );
}

/**
 * Takes the agent's pick on every listed question and folds their cards, keeping files he attached.
 * Nothing is sent. The box he types in may hand over its words after the list was made, so a card
 * that holds an answer by now is left alone.
 */
export function takePicks(picks: readonly PickToTake[]): void {
  const taken = picks.filter((pick) => !hasUnsentAnswer(answerNow(pick)));
  for (const pick of taken) {
    const { serverId, agentId, question } = pick;
    saveQuestionAnswer({
      serverId,
      agentId,
      questionId: question.id,
      question,
      answer: { pick: true, text: "", files: answerNow(pick)?.files ?? [] },
    });
  }
  foldAnsweredCards(taken);
}
