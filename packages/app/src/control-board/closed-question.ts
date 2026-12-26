import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { questionKey, type NeedsYouChat } from "@/needs-you/model";
import { listBoardQuestions } from "./model";

// A question answered on another device, or dropped by its agent, while the owner types in it
// (docs/control-board.md, "Chat beside the question"). Its card stays where it is until he closes
// it: his words are not lost, and Android has no removed box whose cursor lands in the chat.

/** A question that closed under the owner's hands, and where its card was. */
export interface ClosedQuestion {
  /** `questionKey`. */
  key: string;
  /** What he had typed; never sent. */
  words: string;
  agentId: string;
  /** Without its pick and answer, so nothing on the board can answer or send it. */
  question: AgentOpenQuestion;
  /** The chat with this question alone, for when the chat waits on nothing else. */
  chat: NeedsYouChat;
  /** The questions its agent asked before it, and its place among the chat's agents and chats. */
  after: readonly string[];
  groupIndex: number;
  chatIndex: number;
}

/** The question typed in, as the board last showed it, once `chats` no longer has it. */
export function findClosedQuestion(input: {
  chats: readonly NeedsYouChat[];
  shown: readonly NeedsYouChat[];
  typedIn: { key: string; words: string };
}): ClosedQuestion | null {
  const { key, words } = input.typedIn;
  if (hasQuestion(input.chats, key)) return null;
  for (const [chatIndex, chat] of input.shown.entries()) {
    for (const [groupIndex, { agentId, questions }] of chat.questionGroups.entries()) {
      const at = questions.findIndex(
        (entry) => questionKey(chat.serverId, agentId, entry.id) === key,
      );
      if (at < 0) continue;
      const question = { ...questions[at], pick: null, answer: undefined };
      return {
        key,
        words,
        agentId,
        question,
        chat: {
          ...chat,
          questionGroups: [{ agentId, questions: [question] }],
          permissions: [],
          waitingCommands: [],
        },
        after: questions.slice(0, at).map((entry) => entry.id),
        groupIndex,
        chatIndex,
      };
    }
  }
  return null;
}

/** The chats with every closed question back where its card was. */
export function keepClosedQuestions(
  chats: readonly NeedsYouChat[],
  closed: readonly ClosedQuestion[],
): NeedsYouChat[] {
  return closed.reduce<NeedsYouChat[]>(
    (kept, entry) => keepClosedQuestion(kept, entry),
    [...chats],
  );
}

function insertAt<T>(list: readonly T[], index: number, item: T): T[] {
  return [...list.slice(0, index), item, ...list.slice(index)];
}

function keepClosedQuestion(chats: NeedsYouChat[], closed: ClosedQuestion): NeedsYouChat[] {
  if (hasQuestion(chats, closed.key)) return chats;
  if (!chats.some((chat) => chat.key === closed.chat.key)) {
    return insertAt(chats, closed.chatIndex, closed.chat);
  }
  return chats.map((chat) => {
    if (chat.key !== closed.chat.key) return chat;
    const { agentId, question, after, groupIndex } = closed;
    if (!chat.questionGroups.some((group) => group.agentId === agentId)) {
      const group = { agentId, questions: [question] };
      return { ...chat, questionGroups: insertAt(chat.questionGroups, groupIndex, group) };
    }
    return {
      ...chat,
      questionGroups: chat.questionGroups.map((group) => {
        if (group.agentId !== agentId) return group;
        const at = group.questions.filter((entry) => after.includes(entry.id)).length;
        return { agentId, questions: insertAt(group.questions, at, question) };
      }),
    };
  });
}

/** The same ask is open again, as after a host that was away for a moment. */
export function isAskedAgain(chats: readonly NeedsYouChat[], closed: ClosedQuestion): boolean {
  return chats.some((chat) =>
    listBoardQuestions(chat).some(
      ({ key, question }) => key === closed.key && question.askedAt === closed.question.askedAt,
    ),
  );
}

function hasQuestion(chats: readonly NeedsYouChat[], key: string): boolean {
  return chats.some((chat) => listBoardQuestions(chat).some((entry) => entry.key === key));
}
