import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import {
  questionKey,
  type AnswerFor,
  type NeedsYouChat,
  type NeedsYouSessionInput,
} from "@/needs-you/model";
import { isQuestionAnswered } from "@/questions/answer-message";
import { deriveEffectiveWorkspaceStatus } from "@/workspace-status";

// The control board's model (docs/control-board.md). The board shows the chats Needs you lists
// (`listNeedsYouChats`) and answers through the same answer store, so everything here is a view
// over that list: which chat is in the big area, what SEND counts, what ALL PICKS takes.

/** One open question on the board, with the agent that asked it. */
export interface BoardQuestion {
  key: string;
  agentId: string;
  question: AgentOpenQuestion;
}

/** The chat in the big area and the others waiting, oldest first. */
export interface BoardQueue {
  focus: NeedsYouChat | null;
  nextUp: NeedsYouChat[];
}

/** A chat whose agent is working: the WORKING lamp and the running list. */
export interface WorkingChat {
  key: string;
  serverId: string;
  workspaceId: string;
  projectName: string | null;
  title: string;
  /** When it started running, in ms; null when the host did not say. */
  runningSince: number | null;
}

/** Every open question of a chat, in the order its agents asked them. */
export function listBoardQuestions(chat: NeedsYouChat): BoardQuestion[] {
  return chat.questionGroups.flatMap((group) =>
    group.questions.map((question) => ({
      key: questionKey(chat.serverId, group.agentId, question.id),
      agentId: group.agentId,
      question,
    })),
  );
}

/**
 * Leaves out the questions a SEND just answered until the host closes them, so a chat whose
 * cards all went leaves the queue at once and a chat with skipped cards shows only those. A chat
 * that still has a permission box or a command to run stays.
 */
export function hideSentQuestions(
  chats: readonly NeedsYouChat[],
  sent: ReadonlySet<string>,
): NeedsYouChat[] {
  if (sent.size === 0) return [...chats];
  return chats.flatMap((chat) => {
    const groups = chat.questionGroups.flatMap((group) => {
      const questions = group.questions.filter(
        (question) => !sent.has(questionKey(chat.serverId, group.agentId, question.id)),
      );
      return questions.length > 0 ? [{ ...group, questions }] : [];
    });
    const hadQuestions = chat.questionGroups.length > 0;
    const allSent = hadQuestions && groups.length === 0;
    if (allSent && chat.permissions.length === 0 && chat.waitingCommands.length === 0) return [];
    return [{ ...chat, questionGroups: groups }];
  });
}

/**
 * The focused chat and the rest, oldest first. The chat that waited longest is focused until the
 * owner picks another (Next up, NEXT CHAT); a picked chat that stopped waiting falls back to the
 * oldest.
 */
export function buildBoardQueue(
  chats: readonly NeedsYouChat[],
  focusKey: string | null,
): BoardQueue {
  const focus = chats.find((chat) => chat.key === focusKey) ?? chats[0] ?? null;
  return { focus, nextUp: chats.filter((chat) => chat !== focus) };
}

/** The chat NEXT CHAT moves to: the next one in the queue, back to the oldest after the last. */
export function nextChatKey(
  chats: readonly NeedsYouChat[],
  focusKey: string | null,
): string | null {
  if (chats.length === 0) return null;
  const index = chats.findIndex((chat) => chat.key === focusKey);
  return chats[(index + 1) % chats.length]?.key ?? null;
}

/** What the SEND key's legend counts: answered cards, and the chats they sit in. */
export function countReadyToSend(
  chats: readonly NeedsYouChat[],
  answerFor: AnswerFor,
): { answers: number; chats: number } {
  let answers = 0;
  let readyChats = 0;
  for (const chat of chats) {
    let inChat = 0;
    for (const group of chat.questionGroups) {
      for (const question of group.questions) {
        if (isQuestionAnswered(answerFor(chat.serverId, group.agentId, question))) inChat += 1;
      }
    }
    answers += inChat;
    if (inChat > 0) readyChats += 1;
  }
  return { answers, chats: readyChats };
}

/**
 * The cards ALL PICKS takes: every open card with an agent's pick and no answer yet. A card the
 * owner already answered keeps his answer, and one with no pick stays for his own words.
 */
export interface PickToTake {
  serverId: string;
  agentId: string;
  questionId: string;
  /** Files already attached to the half answer; taking the pick keeps them. */
  files: AgentQuestionAnswer["files"];
}

export function listPicksToTake(
  chats: readonly NeedsYouChat[],
  answerFor: AnswerFor,
): PickToTake[] {
  return chats.flatMap((chat) =>
    chat.questionGroups.flatMap((group) =>
      group.questions.flatMap((question): PickToTake[] => {
        const answer = answerFor(chat.serverId, group.agentId, question);
        if (!question.pick || isQuestionAnswered(answer)) return [];
        return [
          {
            serverId: chat.serverId,
            agentId: group.agentId,
            questionId: question.id,
            files: answer?.files ?? [],
          },
        ];
      }),
    ),
  );
}

/**
 * Every chat whose agent is working, on every host, the one running longest first. Reads the
 * same status the sidebar dots read, so the WORKING lamp and the green dots agree.
 */
export function listWorkingChats(
  sessions: Readonly<Record<string, NeedsYouSessionInput>>,
): WorkingChat[] {
  const chats: WorkingChat[] = [];
  for (const [serverId, session] of Object.entries(sessions)) {
    for (const [workspaceId, workspace] of session.workspaces) {
      if (workspace.background || workspace.archivingAt) continue;
      const effective = deriveEffectiveWorkspaceStatus({
        serverId,
        workspace,
        workspaceAgentActivity: session.workspaceAgentActivity,
      });
      if (effective.status !== "running") continue;
      chats.push({
        key: `${serverId}:${workspaceId}`,
        serverId,
        workspaceId,
        projectName: workspace.projectCustomName ?? workspace.projectDisplayName ?? null,
        title: workspace.title ?? workspace.name,
        runningSince: effective.enteredAt?.getTime() ?? null,
      });
    }
  }
  return chats.sort(
    (a, b) =>
      (a.runningSince ?? Number.MAX_SAFE_INTEGER) - (b.runningSince ?? Number.MAX_SAFE_INTEGER) ||
      a.key.localeCompare(b.key),
  );
}

/** A lit timer: "4:07" under an hour, "1:04:07" under a day, then "2d 03h". */
export function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const pad = (value: number) => String(value).padStart(2, "0");
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${pad(hours % 24)}h`;
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${minutes}:${pad(seconds)}`;
}
