import { useCallback, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { ActiveTurnBehavior, AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { resolveSendNowBehavior } from "@/composer/input/state";
import { useToast } from "@/contexts/toast-context";
import { useAppSettings } from "@/hooks/use-settings";
import { goesOutText } from "@/hosts/goes-out-text";
import { answerOnCard, isQuestionAnswered } from "@/questions/answer-message";
import {
  answerKey,
  questionAnswerScopeKey,
  useQuestionAnswerStore,
} from "@/questions/answer-store";
import { getAnswersInMessageBox, useAnswersInMessageBox } from "@/questions/in-message-box";
import { sendQuestionAnswers } from "@/questions/send-answers";
import { recordTap } from "@/usage-store/taps";
import { questionKey, type AnswerFor, type NeedsYouChat } from "./model";

// One Send for many chats, shared by Needs you and the control board (docs/control-board.md):
// both read the same half answers and send the same messages, so an answer typed on one page
// shows on the other and in the chat.

/**
 * The answer a card shows: this device's newer half answer, else the host's. None while it stands
 * in the chat's message box, which sends it.
 */
export function useAnswerFor(): AnswerFor {
  const local = useQuestionAnswerStore((state) => state.answers);
  const typing = useQuestionAnswerStore((state) => state.typing);
  const inMessageBox = useAnswersInMessageBox();
  return useCallback(
    (serverId, agentId, question) => {
      const key = answerKey(serverId, agentId, question.id);
      if (inMessageBox.has(key)) return undefined;
      return answerOnCard(
        question,
        local[questionAnswerScopeKey(serverId, agentId)]?.[question.id],
        key in typing,
      );
    },
    [inMessageBox, local, typing],
  );
}

/**
 * Every card on the given chats, and how many of them hold an answer. One whose answer stands in
 * its chat's message box is not a card here.
 */
export function countAnswers(chats: readonly NeedsYouChat[], answerFor: AnswerFor) {
  let total = 0;
  let answered = 0;
  const inMessageBox = getAnswersInMessageBox();
  for (const chat of chats) {
    for (const group of chat.questionGroups) {
      for (const question of group.questions) {
        if (inMessageBox.has(answerKey(chat.serverId, group.agentId, question.id))) continue;
        total += 1;
        if (isQuestionAnswered(answerFor(chat.serverId, group.agentId, question))) answered += 1;
      }
    }
  }
  return { total, answered };
}

/** What the toast after one Send says. */
export function sentToastText(t: TFunction, count: number, waitsForHost: string | null): string {
  return waitsForHost ? goesOutText(t, waitsForHost) : t("needsYou.sent", { count });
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
  /** A host one of them waits for; null when every message is with its host. */
  waitsForHost: string | null;
}

/**
 * One message per agent with answered cards, each carrying only that agent's answers. A chat
 * that fails keeps its answers and the others still go.
 */
export async function sendEveryChat(input: {
  chats: readonly NeedsYouChat[];
  answerFor: AnswerFor;
  activeTurnBehavior: ActiveTurnBehavior;
  /** The host did not take the message; `reason` is the error's own words. */
  onFailed: (chat: NeedsYouChat, reason: string | null) => void;
}): Promise<SendEveryChatResult> {
  let waitsForHost: string | null = null;
  const results = await Promise.all(
    input.chats.map(async (chat): Promise<string[] | null> => {
      try {
        const sent = await Promise.all(
          chat.questionGroups.map(async (group) => {
            const answerFor = (question: AgentOpenQuestion) =>
              input.answerFor(chat.serverId, group.agentId, question);
            // Read before sending: a sent message clears this device's copies.
            const ids = group.questions
              .filter((question) => isQuestionAnswered(answerFor(question)))
              .map((question) => question.id);
            const outcome = await sendQuestionAnswers({
              serverId: chat.serverId,
              agentId: group.agentId,
              questions: group.questions,
              answerFor,
              activeTurnBehavior: input.activeTurnBehavior,
            });
            if (outcome === "waiting") waitsForHost = chat.serverId;
            return outcome ? ids.map((id) => questionKey(chat.serverId, group.agentId, id)) : [];
          }),
        );
        const keys = sent.flat();
        return keys.length > 0 ? keys : null;
      } catch (error) {
        input.onFailed(chat, readFailureReason(error));
        return null;
      }
    }),
  );
  const sentKeys = results.filter((keys): keys is string[] => keys !== null);
  return { sentChats: sentKeys.length, sentQuestions: sentKeys.flat(), waitsForHost };
}

/**
 * Send with the page's toasts: "Sent to 2 chats" or "Goes out when omen is back", and one error
 * per chat that failed.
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
      try {
        const result = await sendEveryChat({
          chats,
          answerFor,
          activeTurnBehavior: resolveSendNowBehavior(settings),
          onFailed: (chat) => toast.error(t("needsYou.sendFailed", { title: chat.title })),
        });
        if (result.sentChats > 0)
          toast.show(sentToastText(t, result.sentChats, result.waitsForHost));
        return result;
      } finally {
        setSending(false);
      }
    },
    [answerFor, settings, t, toast],
  );
  return { sending, send };
}
