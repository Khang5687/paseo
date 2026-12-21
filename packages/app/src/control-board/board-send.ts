import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ActiveTurnBehavior } from "@getpaseo/protocol/messages";
import { dispatchComposerAgentMessage } from "@/composer/actions";
import { resolveSendNowBehavior } from "@/composer/input/state";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { useToast } from "@/contexts/toast-context";
import { useAppSettings } from "@/hooks/use-settings";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { sendEveryChat } from "@/needs-you/send-every-chat";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { recordTap } from "@/usage-store/taps";
import { takeOutBoardReply, type BoardReply } from "./place-store";

// The board's one SEND (docs/control-board.md): the answers Needs you sends (`sendEveryChat`),
// plus the replies typed on READY rows, each as a plain message to its chat. A chat that fails
// keeps its answers or reply; the others still go.

async function sendReply(reply: BoardReply, activeTurnBehavior: ActiveTurnBehavior) {
  const client = getHostRuntimeStore().getClient(reply.serverId);
  if (!client) return false;
  await dispatchComposerAgentMessage({
    client,
    agentId: reply.agentId,
    text: reply.text.trim(),
    attachments: [],
    submission: createMessageSubmissionWriter(reply.serverId),
    activeTurnBehavior,
  });
  takeOutBoardReply(reply.key);
  return true;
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
      try {
        const [answers, replyResults] = await Promise.all([
          sendEveryChat({
            chats,
            answerFor,
            activeTurnBehavior,
            onFailed: (chat) => toast.error(t("needsYou.sendFailed", { title: chat.title })),
          }),
          Promise.all(
            replies.map((reply) =>
              sendReply(reply, activeTurnBehavior).catch(() => {
                toast.error(t("needsYou.sendFailed", { title: reply.title }));
                return false;
              }),
            ),
          ),
        ]);
        // Replies go to READY chats and answers to waiting ones, so no chat gets both.
        const sentChats = answers.sentChats + replyResults.filter(Boolean).length;
        if (sentChats > 0) toast.show(t("needsYou.sent", { count: sentChats }));
        return answers;
      } finally {
        setSending(false);
      }
    },
    [answerFor, settings, t, toast],
  );
  return { sending, send };
}
