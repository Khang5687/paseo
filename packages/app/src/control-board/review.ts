import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { isQuestionAnswered } from "@/questions/answer-message";
import { saveQuestionAnswer } from "@/questions/answer-store";
import { listBoardQuestions } from "./model";
import type { BoardReply } from "./place-store";

// The review behind SEND's count (docs/control-board.md): everything the next SEND sends, by chat,
// so the owner reads each answer once more before it goes.

export interface ReviewAnswer {
  key: string;
  agentId: string;
  question: AgentOpenQuestion;
  answer: AgentQuestionAnswer;
}

export interface ReviewGroup {
  /** The chat's key, `serverId:workspaceId`. */
  key: string;
  serverId: string;
  workspaceId: string;
  projectName: string | null;
  title: string;
  answers: ReviewAnswer[];
  reply: BoardReply | null;
}

/**
 * The answered cards of every waiting chat, in queue order, then the chats that get only a reply.
 * A chat with nothing to send is left out.
 */
export function listReviewGroups(
  chats: readonly NeedsYouChat[],
  answerFor: AnswerFor,
  replies: readonly BoardReply[],
): ReviewGroup[] {
  const replyByKey = new Map(replies.map((reply) => [reply.key, reply]));
  const groups: ReviewGroup[] = [];
  for (const chat of chats) {
    const answers = listBoardQuestions(chat).flatMap((entry): ReviewAnswer[] => {
      const answer = answerFor(chat.serverId, entry.agentId, entry.question);
      if (!answer || !isQuestionAnswered(answer)) return [];
      return [{ key: entry.key, agentId: entry.agentId, question: entry.question, answer }];
    });
    const reply = replyByKey.get(chat.key) ?? null;
    replyByKey.delete(chat.key);
    if (answers.length === 0 && !reply) continue;
    groups.push({
      key: chat.key,
      serverId: chat.serverId,
      workspaceId: chat.workspaceId,
      projectName: chat.projectName,
      title: chat.title,
      answers,
      reply,
    });
  }
  for (const reply of replyByKey.values()) {
    groups.push({
      key: reply.key,
      serverId: reply.serverId,
      workspaceId: reply.workspaceId,
      projectName: reply.projectName,
      title: reply.title,
      answers: [],
      reply,
    });
  }
  return groups;
}

/**
 * Takes an answer back out of the next SEND: the card is open again on every device, since the
 * empty answer is newer than the one the host holds. Files stay out too.
 */
export function takeOutAnswer(input: {
  serverId: string;
  agentId: string;
  questionId: string;
}): void {
  saveQuestionAnswer({ ...input, answer: { pick: false, text: "", files: [] } });
}
