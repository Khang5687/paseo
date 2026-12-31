import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { sendToChat, type ChatSendOutcome, type SendPress } from "@/composer/send-to-chat";
import { answerFilesAsAttachments, buildAnswerMessage } from "./answer-message";
import { questionAnswerScopeKey, settleSentAnswers, useQuestionAnswerStore } from "./answer-store";
import { hostReadsGoWithPick } from "./host-reads-go-with-pick";

/**
 * Send one agent the answered cards among its open questions, as one message with one line per
 * card, and forget those answers here once the host took it. Skipped cards stay open, and so do
 * words typed while the message was on its way. When the host is away the message waits for it, and
 * its cards with it (docs/send-in-background.md). A tap and a hold on Send do what they do in the
 * chat's message box; one that queues keeps the answers here, for he can take the message back.
 * Resolves null when no card was answered, so nothing was sent.
 */
export async function sendQuestionAnswers(input: {
  serverId: string;
  agentId: string;
  questions: readonly AgentOpenQuestion[];
  answerFor: (question: AgentOpenQuestion) => AgentQuestionAnswer | undefined;
  press: SendPress;
}): Promise<ChatSendOutcome | null> {
  const { serverId, agentId, press } = input;
  const message = buildAnswerMessage(
    input.questions,
    input.answerFor,
    hostReadsGoWithPick(serverId),
  );
  if (!message) return null;
  const readLocal = () =>
    useQuestionAnswerStore.getState().answers[questionAnswerScopeKey(serverId, agentId)] ?? {};
  const sent = readLocal();
  const outcome = await sendToChat({
    serverId,
    agentId,
    text: message.agentText,
    attachments: answerFilesAsAttachments(message.files),
    questionIds: message.questionIds,
    press,
  });
  if (outcome === "waiting") return outcome;
  const now = readLocal();
  const unchanged = message.questionIds.filter(
    (questionId) => now[questionId] === sent[questionId],
  );
  settleSentAnswers({
    serverId,
    agentId,
    questionIds: unchanged,
    isQueued: outcome === "queued",
  });
  return outcome;
}
