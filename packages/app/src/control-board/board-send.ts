import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ActiveTurnBehavior } from "@getpaseo/protocol/messages";
import { dispatchComposerAgentMessage } from "@/composer/actions";
import { resolveSendNowBehavior } from "@/composer/input/state";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { useToast } from "@/contexts/toast-context";
import { useAppSettings } from "@/hooks/use-settings";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { readFailureReason, sendEveryChat } from "@/needs-you/send-every-chat";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { recordTap } from "@/usage-store/taps";
import { listAnsweredKeys } from "./model";
import {
  setSendFailures,
  takeOutBoardReply,
  type BoardReply,
  type SendFailure,
} from "./place-store";

// The board's one SEND (docs/control-board.md): the answers Needs you sends (`sendEveryChat`),
// plus the replies typed on READY rows, each as a plain message to its chat. A chat that fails
// keeps its answers or reply and says so on its card (`sendFailures`); the others still go.

async function sendMessage(
  { serverId, agentId }: { serverId: string; agentId: string },
  text: string,
  activeTurnBehavior: ActiveTurnBehavior,
): Promise<void> {
  const client = getHostRuntimeStore().getClient(serverId);
  if (!client) throw new Error();
  await dispatchComposerAgentMessage({
    client,
    agentId,
    text,
    attachments: [],
    submission: createMessageSubmissionWriter(serverId),
    activeTurnBehavior,
  });
}

async function sendReply(reply: BoardReply, activeTurnBehavior: ActiveTurnBehavior) {
  await sendMessage(reply, reply.text.trim(), activeTurnBehavior);
  takeOutBoardReply(reply.key);
}

/** A key that says a fixed line to a chat ("Try again"). It goes at once, and a toast says so. */
export function useBoardMessage(): (
  chat: { serverId: string; agentId: string; title: string },
  text: string,
) => Promise<void> {
  const { t } = useTranslation();
  const toast = useToast();
  const { settings } = useAppSettings();
  return useCallback(
    async (chat, text) => {
      try {
        await sendMessage(chat, text, resolveSendNowBehavior(settings));
        toast.show(t("markup.sent", { title: chat.title }));
      } catch {
        toast.error(t("needsYou.sendFailed", { title: chat.title }));
      }
    },
    [settings, t, toast],
  );
}

export function useBoardSend(answerFor: AnswerFor) {
  const { t } = useTranslation();
  const toast = useToast();
  const { settings } = useAppSettings();
  const [sending, setSending] = useState(false);
  const send = useCallback(
    async (chats: readonly NeedsYouChat[], replies: readonly BoardReply[]) => {
      recordTap("needs_you_answer");
      setSending(true);
      const activeTurnBehavior = resolveSendNowBehavior(settings);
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
            activeTurnBehavior,
            onFailed: (chat, reason) =>
              fail(chat, { questions: listAnsweredKeys(chat, answerFor), reason }),
          }),
          Promise.all(
            replies.map((reply) =>
              sendReply(reply, activeTurnBehavior).then(
                () => true,
                (error: unknown) => {
                  fail(reply, { questions: [], reason: readFailureReason(error) });
                  return false;
                },
              ),
            ),
          ),
        ]);
        // Replies go to READY chats and answers to waiting ones, so no chat gets both.
        const sentChats = answers.sentChats + replyResults.filter(Boolean).length;
        if (sentChats > 0) toast.show(t("needsYou.sent", { count: sentChats }));
        return answers;
      } finally {
        setSendFailures(failures);
        setSending(false);
      }
    },
    [answerFor, settings, t, toast],
  );
  return { sending, send };
}
