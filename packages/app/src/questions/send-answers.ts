import type {
  ActiveTurnBehavior,
  AgentOpenQuestion,
  AgentQuestionAnswer,
} from "@getpaseo/protocol/messages";
import { dispatchComposerAgentMessage, type ComposerSendOutcome } from "@/composer/actions";
import { createComposerOutbox } from "@/composer/outbox";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { buildAnswerMessage } from "./answer-message";
import {
  clearQuestionAnswers,
  questionAnswerScopeKey,
  useQuestionAnswerStore,
} from "./answer-store";
import { hostReadsGoWithPick } from "./host-reads-go-with-pick";

/**
 * Send one agent the answered cards among its open questions, as one message with one line per
 * card, and forget those answers here once the host took it. Skipped cards stay open, and so do
 * words typed while the message was on its way. When the host is away the message waits for it, and
 * its cards with it (docs/send-in-background.md). Resolves null when no card was answered, so
 * nothing was sent.
 */
export async function sendQuestionAnswers(input: {
  serverId: string;
  agentId: string;
  questions: readonly AgentOpenQuestion[];
  answerFor: (question: AgentOpenQuestion) => AgentQuestionAnswer | undefined;
  activeTurnBehavior: ActiveTurnBehavior;
}): Promise<ComposerSendOutcome | null> {
  const { serverId, agentId, activeTurnBehavior } = input;
  const message = buildAnswerMessage(
    input.questions,
    input.answerFor,
    hostReadsGoWithPick(serverId),
  );
  if (!message) return null;
  const readLocal = () =>
    useQuestionAnswerStore.getState().answers[questionAnswerScopeKey(serverId, agentId)] ?? {};
  const sent = readLocal();
  const outcome = await dispatchComposerAgentMessage({
    client: getHostRuntimeStore().getClient(serverId),
    agentId,
    text: message.agentText,
    attachments: message.files.map((file) => ({
      kind: "file" as const,
      attachment: { type: "uploaded_file" as const, ...file },
    })),
    submission: createMessageSubmissionWriter(serverId),
    outbox: createComposerOutbox(serverId, agentId),
    questionIds: message.questionIds,
    activeTurnBehavior,
  });
  if (outcome === "waiting") return outcome;
  const now = readLocal();
  const unchanged = message.questionIds.filter(
    (questionId) => now[questionId] === sent[questionId],
  );
  clearQuestionAnswers({ serverId, agentId, questionIds: unchanged });
  return outcome;
}
