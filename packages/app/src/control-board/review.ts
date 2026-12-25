import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { isQuestionAnswered } from "@/questions/answer-message";
import { saveQuestionAnswer } from "@/questions/answer-store";
import { listBoardQuestions } from "./model";
import type { BoardReply } from "./reply-store";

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
  /** One per agent he wrote to: after /clear a chat can have two. */
  replies: BoardReply[];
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
  const repliesByChat = new Map<string, BoardReply[]>();
  for (const reply of replies) {
    const chatKey = `${reply.serverId}:${reply.workspaceId}`;
    repliesByChat.set(chatKey, [...(repliesByChat.get(chatKey) ?? []), reply]);
  }
  const groups: ReviewGroup[] = [];
  for (const chat of chats) {
    const answers = listBoardQuestions(chat).flatMap((entry): ReviewAnswer[] => {
      const answer = answerFor(chat.serverId, entry.agentId, entry.question);
      if (!answer || !isQuestionAnswered(answer)) return [];
      return [{ key: entry.key, agentId: entry.agentId, question: entry.question, answer }];
    });
    const chatReplies = repliesByChat.get(chat.key) ?? [];
    repliesByChat.delete(chat.key);
    if (answers.length === 0 && chatReplies.length === 0) continue;
    groups.push({
      key: chat.key,
      serverId: chat.serverId,
      workspaceId: chat.workspaceId,
      projectName: chat.projectName,
      title: chat.title,
      answers,
      replies: chatReplies,
    });
  }
  for (const [key, chatReplies] of repliesByChat) {
    const { serverId, workspaceId, projectName, title } = chatReplies[0]!;
    groups.push({
      key,
      serverId,
      workspaceId,
      projectName,
      title,
      answers: [],
      replies: chatReplies,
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
