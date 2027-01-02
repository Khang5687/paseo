import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { sendToChat, type SendPress } from "@/composer/send-to-chat";
import { useToast } from "@/contexts/toast-context";
import { goesOutText } from "@/hosts/goes-out-text";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { readFailureReason, sendEveryChat, sentToastText } from "@/needs-you/send-every-chat";
import { recordTap } from "@/usage-store/taps";
import { holdSendingAnswers, listAnsweredKeys } from "./model";
import { setSendFailures, type SendFailure } from "./place-store";
import { chatKeyOf, takeOutBoardReply, type BoardReply } from "./reply-store";

// The board's one SEND (docs/control-board.md): the answers Needs you sends (`sendEveryChat`),
// plus the replies typed on READY rows, each as a plain message to its chat. A chat that fails
// keeps its answers or reply and says so on its card (`sendFailures`); the others still go. A tap
// and a hold on it do in each chat what they do on its message box's Send.

async function sendReply(reply: BoardReply, press: SendPress) {
  const { serverId, agentId } = reply;
  const outcome = await sendToChat({
    serverId,
    agentId,
    text: reply.text.trim(),
    attachments: [],
    press,
  });
  takeOutBoardReply(reply.key);
  return outcome;
}

/** A key that says a fixed line to a chat ("Try again"). It goes at once, and a toast says so. */
export function useBoardMessage(): (
  chat: { serverId: string; agentId: string; title: string },
  text: string,
) => Promise<void> {
  const { t } = useTranslation();
  const toast = useToast();
  return useCallback(
    async (chat, text) => {
      try {
        const { serverId, agentId } = chat;
        const outcome = await sendToChat({
          serverId,
          agentId,
          text,
          attachments: [],
          press: "tap",
        });
        toast.show(
          outcome === "waiting"
            ? goesOutText(t, chat.serverId)
            : t("markup.sent", { title: chat.title }),
        );
      } catch {
        toast.error(t("needsYou.sendFailed", { title: chat.title }));
      }
    },
    [t, toast],
  );
}

export function useBoardSend(answerFor: AnswerFor): {
  sending: boolean;
  /** What the board shows: while a SEND runs, also the answers it took. */
  shownAnswerFor: AnswerFor;
  /** `onSent` runs before the board shows the live answers again. */
  send: (
    press: SendPress,
    chats: readonly NeedsYouChat[],
    replies: readonly BoardReply[],
    onSent: (questions: readonly string[]) => void,
  ) => Promise<void>;
} {
  const { t } = useTranslation();
  const toast = useToast();
  const [sendingAnswers, setSendingAnswers] = useState<{ answerFor: AnswerFor } | null>(null);
  const shownAnswerFor = useMemo(
    () => (sendingAnswers ? holdSendingAnswers(sendingAnswers.answerFor, answerFor) : answerFor),
    [answerFor, sendingAnswers],
  );
  const send = useCallback(
    async (
      press: SendPress,
      chats: readonly NeedsYouChat[],
      replies: readonly BoardReply[],
      onSent: (questions: readonly string[]) => void,
    ) => {
      recordTap("needs_you_answer");
      setSendingAnswers({ answerFor });
      const failures: Record<string, SendFailure> = {};
      const fail = (chat: { key: string; title: string }, failure: SendFailure) => {
        failures[chat.key] = failure;
        toast.error(t("needsYou.sendFailed", { title: chat.title }));
      };
      setSendFailures({});
      try {
        const [answers, replyResults] = await Promise.all([
          sendEveryChat({
            chats,
            answerFor,
            press,
            onFailed: (chat, reason) =>
              fail(chat, { questions: listAnsweredKeys(chat, answerFor), reason }),
          }),
          Promise.all(
            replies.map((reply) =>
              sendReply(reply, press).catch((error: unknown) => {
                fail(reply, { questions: [], reason: readFailureReason(error) });
                return null;
              }),
            ),
          ),
        ]);
        // Replies go to READY chats and answers to waiting ones, so no chat gets both.
        const repliedChats = new Set(
          replies.filter((_, index) => replyResults[index]).map(chatKeyOf),
        );
        const queuedReplies = new Set(
          replies.filter((_, index) => replyResults[index] === "queued").map(chatKeyOf),
        );
        const sentChats = answers.sentChats + repliedChats.size;
        const queuedChats = answers.queuedChats + queuedReplies.size;
        const waitingReply = replies.find((_, index) => replyResults[index] === "waiting");
        const waitsForHost = answers.waitsForHost ?? waitingReply?.serverId ?? null;
        if (sentChats > 0) {
          toast.show(sentToastText(t, { sentChats, queuedChats, waitsForHost }));
        }
        if (answers.sentQuestions.length > 0) onSent(answers.sentQuestions);
      } finally {
        setSendFailures(failures);
        setSendingAnswers(null);
      }
    },
    [answerFor, t, toast],
  );
  return { sending: sendingAnswers !== null, shownAnswerFor, send };
}
