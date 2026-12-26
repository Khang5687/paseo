import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ActiveTurnBehavior, AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { resolveSendNowBehavior } from "@/composer/input/state";
import { isTransientSendError } from "@/composer/outbox/model";
import { useToast } from "@/contexts/toast-context";
import { useAppSettings } from "@/hooks/use-settings";
import { answerOnCard, buildAnswerMessage, isQuestionAnswered } from "@/questions/answer-message";
import {
  answerKey,
  questionAnswerScopeKey,
  useQuestionAnswerStore,
} from "@/questions/answer-store";
import { sendQuestionAnswers } from "@/questions/send-answers";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { recordTap } from "@/usage-store/taps";
import { questionKey, type AnswerFor, type NeedsYouChat } from "./model";

// One Send for many chats, shared by Needs you and the control board (docs/control-board.md):
// both read the same half answers and send the same messages, so an answer typed on one page
// shows on the other and in the chat.

/** The answer a card shows: this device's newer half answer, else the host's. */
export function useAnswerFor(): AnswerFor {
  const local = useQuestionAnswerStore((state) => state.answers);
  const typing = useQuestionAnswerStore((state) => state.typing);
  return useCallback(
    (serverId, agentId, question) =>
      answerOnCard(
        question,
        local[questionAnswerScopeKey(serverId, agentId)]?.[question.id],
        answerKey(serverId, agentId, question.id) in typing,
      ),
    [local, typing],
  );
}

/** Every card on the given chats, and how many of them hold an answer. */
export function countAnswers(chats: readonly NeedsYouChat[], answerFor: AnswerFor) {
  let total = 0;
  let answered = 0;
  for (const chat of chats) {
    for (const group of chat.questionGroups) {
      for (const question of group.questions) {
        total += 1;
        if (isQuestionAnswered(answerFor(chat.serverId, group.agentId, question))) answered += 1;
      }
    }
  }
  return { total, answered };
}

/** Why a send failed, in the error's own words; null when it has none. */
export function readFailureReason(error: unknown): string | null {
  return (error instanceof Error && error.message.trim()) || null;
}

export interface SendEveryChatResult {
  /** Chats that got a message. */
  sentChats: number;
  /** The questions those messages answered (`questionKey`); the host closes them shortly. */
  sentQuestions: string[];
}

/**
 * One message per agent with answered cards, each carrying only that agent's answers. A chat
 * that fails keeps its answers and the others still go.
 */
export async function sendEveryChat(input: {
  chats: readonly NeedsYouChat[];
  answerFor: AnswerFor;
  activeTurnBehavior: ActiveTurnBehavior;
  /**
   * The host is away (`offline`), or it did not take the message; `reason` is the error's own
   * words.
   */
  onFailed: (chat: NeedsYouChat, reason: string | null, offline: boolean) => void;
}): Promise<SendEveryChatResult> {
  const runtime = getHostRuntimeStore();
  const results = await Promise.all(
    input.chats.map(async (chat): Promise<string[] | null> => {
      const client = runtime.getClient(chat.serverId);
      if (!client) {
        if (countAnswers([chat], input.answerFor).answered > 0) input.onFailed(chat, null, true);
        return null;
      }
      try {
        const sent = await Promise.all(
          chat.questionGroups.map(async (group) => {
            const answerFor = (question: AgentOpenQuestion) =>
              input.answerFor(chat.serverId, group.agentId, question);
            // Read before sending: a sent message clears this device's copies.
            const ids = buildAnswerMessage(group.questions, answerFor)?.questionIds ?? [];
            const didSend = await sendQuestionAnswers({
              client,
              serverId: chat.serverId,
              agentId: group.agentId,
              questions: group.questions,
              answerFor,
              activeTurnBehavior: input.activeTurnBehavior,
            });
            return didSend ? ids.map((id) => questionKey(chat.serverId, group.agentId, id)) : [];
          }),
        );
        const keys = sent.flat();
        return keys.length > 0 ? keys : null;
      } catch (error) {
        input.onFailed(chat, readFailureReason(error), isTransientSendError(error));
        return null;
      }
    }),
  );
  const sentKeys = results.filter((keys): keys is string[] => keys !== null);
  return { sentChats: sentKeys.length, sentQuestions: sentKeys.flat() };
}

/**
 * Send with the page's toasts: "Sent to 2 chats", one error per chat that failed, and one line
 * for every chat whose host is away: their answers are kept on this device.
 */
export function useSendEveryChat(answerFor: AnswerFor) {
  const { t } = useTranslation();
  const toast = useToast();
  const { settings } = useAppSettings();
  const [sending, setSending] = useState(false);
  const send = useCallback(
    async (chats: readonly NeedsYouChat[]): Promise<SendEveryChatResult> => {
      recordTap("needs_you_answer");
      setSending(true);
      let anyOffline = false;
      try {
        const result = await sendEveryChat({
          chats,
          answerFor,
          activeTurnBehavior: resolveSendNowBehavior(settings),
          onFailed: (chat, _reason, offline) => {
            if (offline) anyOffline = true;
            else toast.error(t("needsYou.sendFailed", { title: chat.title }));
          },
        });
        if (anyOffline) toast.error(t("questions.notConnected"));
        if (result.sentChats > 0) toast.show(t("needsYou.sent", { count: result.sentChats }));
        return result;
      } finally {
        setSending(false);
      }
    },
    [answerFor, settings, t, toast],
  );
  return { sending, send };
}
