import type { TFunction } from "i18next";
import { stripMarkdownToText } from "@getpaseo/protocol/agent-attention-notification";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { isQuestionAnswered } from "@/questions/answer-message";
import { isChatFullyAnswered, listBoardQuestions } from "./model";

/** What a waiting chat asks for, in the few words a Next up row has room for. */
export function describeAsk(chat: NeedsYouChat, t: TFunction): string {
  const questionCount = listBoardQuestions(chat).length;
  if (questionCount > 0) return t("board.questions", { count: questionCount });
  if (chat.permissions.length > 0) return t("board.permissionShort");
  if (chat.waitingCommands.length > 0) {
    return (chat.waitingCommandNames ?? chat.waitingCommands).join(", ");
  }
  return t("board.inReply");
}

/**
 * The phone's question bar: the first question still open and what pulling it up is for, or that
 * SEND is the one thing left.
 */
export function describeQuestionBar({
  focus,
  held,
  notSent,
  answerFor,
  t,
}: {
  focus: NeedsYouChat | null;
  /** Where the open chat stands when it waits on nothing. */
  held: string;
  /** The last SEND did not reach the chat. */
  notSent: boolean;
  answerFor: AnswerFor;
  t: TFunction;
}): { waiting: boolean; barTitle: string; barText: string } {
  if (!focus) return { waiting: false, barTitle: held, barText: t("board.pullUpNext") };
  const ask = describeAsk(focus, t);
  if (isChatFullyAnswered(focus, answerFor)) {
    return {
      waiting: true,
      barTitle: t(notSent ? "board.notSent" : "board.answeredTapSend"),
      barText: `${ask}  ·  ${t("board.pullUpSend")}`,
    };
  }
  const questions = listBoardQuestions(focus);
  const open =
    questions.find(
      (entry) => !isQuestionAnswered(answerFor(focus.serverId, entry.agentId, entry.question)),
    ) ?? questions[0];
  const pullUp = t("board.pullUpAnswer");
  if (!open) return { waiting: true, barTitle: ask, barText: pullUp };
  return {
    waiting: true,
    barTitle: stripMarkdownToText(open.question.title) || ask,
    barText: `${ask}  ·  ${pullUp}`,
  };
}
