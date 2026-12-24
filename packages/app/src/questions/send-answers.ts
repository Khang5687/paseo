import type {
  ActiveTurnBehavior,
  AgentOpenQuestion,
  AgentQuestionAnswer,
} from "@getpaseo/protocol/messages";
import { dispatchComposerAgentMessage, type ComposerSendClient } from "@/composer/actions";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { buildAnswerMessage } from "./answer-message";
import {
  clearQuestionAnswers,
  pushAnswersBeforeSend,
  questionAnswerScopeKey,
  useQuestionAnswerStore,
} from "./answer-store";

/**
 * Send one agent the answered cards among its open questions, as one message with one line per
 * card, and forget those answers here once the host took it. Skipped cards stay open, and so do
 * words typed while the message was on its way. Resolves false when no card was answered, so
 * nothing was sent.
 */
export async function sendQuestionAnswers(input: {
  client: ComposerSendClient;
  serverId: string;
  agentId: string;
  questions: readonly AgentOpenQuestion[];
  answerFor: (question: AgentOpenQuestion) => AgentQuestionAnswer | undefined;
  activeTurnBehavior: ActiveTurnBehavior;
}): Promise<boolean> {
  const { client, serverId, agentId, activeTurnBehavior } = input;
  const message = buildAnswerMessage(input.questions, input.answerFor);
  if (!message) return false;
  const readLocal = () =>
    useQuestionAnswerStore.getState().answers[questionAnswerScopeKey(serverId, agentId)] ?? {};
  const sent = readLocal();
  await pushAnswersBeforeSend({ serverId, agentId, questionIds: message.questionIds });
  await dispatchComposerAgentMessage({
    client,
    agentId,
    text: message.text,
    attachments: message.files.map((file) => ({
      kind: "file" as const,
      attachment: { type: "uploaded_file" as const, ...file },
    })),
    submission: createMessageSubmissionWriter(serverId),
    activeTurnBehavior,
  });
  const now = readLocal();
  const unchanged = message.questionIds.filter(
    (questionId) => now[questionId] === sent[questionId],
  );
  clearQuestionAnswers({ serverId, agentId, questionIds: unchanged });
  return true;
}
