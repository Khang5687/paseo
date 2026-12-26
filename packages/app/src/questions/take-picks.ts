import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { hasUnsentAnswer } from "./answer-message";
import { foldAnsweredCards, saveQuestionAnswer } from "./answer-store";

/** What All picks takes: the agent's pick on one question. */
export interface PickToTake {
  serverId: string;
  agentId: string;
  question: AgentOpenQuestion;
  /** Files already attached to the half answer; taking the pick keeps them. */
  files: AgentQuestionAnswer["files"];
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
    const answer = answerFor(question);
    if (!question.pick || question.reply || hasUnsentAnswer(answer)) return [];
    return [{ serverId, agentId, question, files: answer?.files ?? [] }];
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

/** Takes the agent's pick on every listed question and folds their cards. Nothing is sent. */
export function takePicks(picks: readonly PickToTake[]): void {
  for (const { serverId, agentId, question, files } of picks) {
    saveQuestionAnswer({
      serverId,
      agentId,
      questionId: question.id,
      question,
      answer: { pick: true, text: "", files },
    });
  }
  foldAnsweredCards(picks);
}
