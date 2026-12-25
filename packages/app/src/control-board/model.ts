import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import {
  questionKey,
  type AnswerFor,
  type NeedsYouChat,
  type NeedsYouSessionInput,
} from "@/needs-you/model";
import { isQuestionAnswered } from "@/questions/answer-message";
import { deriveEffectiveWorkspaceStatus } from "@/workspace-status";
import type { SendFailure } from "./place-store";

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

/** The chat a SEND answered a question of, as it waited then. */
export interface SentTo {
  chatKey: string;
  waitingSince: number | null;
}

/** Questions a SEND answered (`questionKey`), each with its chat. */
export type SentQuestions = ReadonlyMap<string, SentTo>;

/** A chat whose agent is working: the WORKING lamp and the running list. */
export interface WorkingChat {
  key: string;
  serverId: string;
  workspaceId: string;
  projectId: string | null;
  projectName: string | null;
  title: string;
  /** When its turn began, in ms; null when no turn is open, as when only a subagent works. */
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
  sent: SentQuestions,
): NeedsYouChat[] {
  if (sent.size === 0) return [...chats];
  const answered = [...sent.values()];
  return chats.flatMap((chat) => {
    if (answered.some((to) => isClosingSent(chat, to))) return [];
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
 * The host closes a chat's questions and ends its waiting in two updates. Between them the chat
 * still waits, with nothing left to answer; a new wait has a new start.
 */
export function isClosingSent(chat: NeedsYouChat, to: SentTo): boolean {
  return (
    chat.key === to.chatKey &&
    chat.waitingSince === to.waitingSince &&
    chat.questionGroups.length === 0 &&
    chat.permissions.length === 0 &&
    chat.waitingCommands.length === 0
  );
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

/**
 * A chat the owner is done with until SEND: every open card holds an answer, and no permission
 * box or command waits on him. A chat that asks only in its reply has no card to answer here, so
 * it is never done.
 */
export function isChatFullyAnswered(chat: NeedsYouChat, answerFor: AnswerFor): boolean {
  if (chat.permissions.length > 0 || chat.waitingCommands.length > 0) return false;
  const questions = listBoardQuestions(chat);
  return (
    questions.length > 0 &&
    questions.every((entry) =>
      isQuestionAnswered(answerFor(chat.serverId, entry.agentId, entry.question)),
    )
  );
}

/**
 * The chat NEXT CHAT moves to: the next one in the queue that still needs the owner, back to the
 * oldest after the last. Null when no other chat needs him.
 */
export function nextChatKey(
  chats: readonly NeedsYouChat[],
  focusKey: string | null,
  answerFor: AnswerFor,
): string | null {
  const count = chats.length;
  const start = chats.findIndex((chat) => chat.key === focusKey);
  for (let step = 1; step <= count; step += 1) {
    const chat = chats[(((start + step) % count) + count) % count];
    if (!chat || chat.key === focusKey) continue;
    if (!isChatFullyAnswered(chat, answerFor)) return chat.key;
  }
  return null;
}

/** Every waiting chat holds all its answers: the board says so and SEND is the one key left. */
export function allChatsAnswered(chats: readonly NeedsYouChat[], answerFor: AnswerFor): boolean {
  return chats.length > 0 && chats.every((chat) => isChatFullyAnswered(chat, answerFor));
}

/** The chat's answered questions, which SEND takes. */
export function listAnsweredKeys(chat: NeedsYouChat, answerFor: AnswerFor): string[] {
  return listBoardQuestions(chat)
    .filter((entry) => isQuestionAnswered(answerFor(chat.serverId, entry.agentId, entry.question)))
    .map((entry) => entry.key);
}

/**
 * The answers to show while a SEND runs. Each message that goes clears this device's answers, but
 * its questions stay open until the whole SEND is over, so an answer it took still counts.
 */
export function holdSendingAnswers(sending: AnswerFor, live: AnswerFor): AnswerFor {
  return (serverId, agentId, question) => {
    const now = live(serverId, agentId, question);
    if (isQuestionAnswered(now)) return now;
    const taken = sending(serverId, agentId, question);
    return isQuestionAnswered(taken) ? taken : now;
  };
}

/** The last SEND's failure for this chat, while a question it should have answered is open. */
export function findSendFailure(
  failures: Readonly<Record<string, SendFailure>>,
  chat: NeedsYouChat,
): SendFailure | null {
  const failure = failures[chat.key];
  const open =
    failure && listBoardQuestions(chat).some(({ key }) => failure.questions.includes(key));
  return open ? failure : null;
}

/** A reply that waits for SEND, as SEND counts it. */
export interface ReplyToSend {
  serverId: string;
  workspaceId: string;
  projectName: string | null;
}

/**
 * What SEND's legend counts: answered cards and replies, the chats they go to and the projects
 * those chats are in. A chat in no project counts as a project of its own.
 */
export function countReadyToSend(
  chats: readonly NeedsYouChat[],
  answerFor: AnswerFor,
  replies: readonly ReplyToSend[] = [],
): { answers: number; chats: number; projects: number } {
  let answers = 0;
  const readyChats = new Set<string>();
  const projects = new Set<string>();
  const add = (key: string, projectName: string | null) => {
    readyChats.add(key);
    projects.add(projectName ? `project:${projectName}` : `chat:${key}`);
  };
  for (const chat of chats) {
    let inChat = 0;
    for (const group of chat.questionGroups) {
      for (const question of group.questions) {
        if (isQuestionAnswered(answerFor(chat.serverId, group.agentId, question))) inChat += 1;
      }
    }
    answers += inChat;
    if (inChat > 0) add(chat.key, chat.projectName);
  }
  for (const reply of replies) {
    answers += 1;
    add(`${reply.serverId}:${reply.workspaceId}`, reply.projectName);
  }
  return { answers, chats: readyChats.size, projects: projects.size };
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

/** The earliest open turn among a chat's agents. */
function turnStartedAt(session: NeedsYouSessionInput, workspaceId: string): number | null {
  let earliest: number | null = null;
  for (const agentId of session.threadAgents.get(workspaceId)?.agentIds ?? []) {
    const turn = session.agents.get(agentId)?.turn;
    if (turn?.phase !== "open" || !turn.startedAt) continue;
    const startedAt = turn.startedAt.getTime();
    if (earliest === null || startedAt < earliest) earliest = startedAt;
  }
  return earliest;
}

/**
 * Every chat whose agent is working, on every host, the one running longest first. Reads the
 * same status the sidebar dots read, so the WORKING lamp and the green dots agree. The time comes
 * from the turn: the host keeps the status's own time per connection, so a new connection starts
 * it over at the chat's last activity.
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
        projectId: workspace.projectId ?? null,
        projectName: workspace.projectCustomName ?? workspace.projectDisplayName ?? null,
        title: workspace.title ?? workspace.name,
        runningSince: turnStartedAt(session, workspaceId),
      });
    }
  }
  return chats.sort(
    (a, b) =>
      (a.runningSince ?? Number.MAX_SAFE_INTEGER) - (b.runningSince ?? Number.MAX_SAFE_INTEGER) ||
      a.key.localeCompare(b.key),
  );
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function splitElapsed(ms: number): {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
} {
  const total = Math.max(0, Math.floor(ms / 1000));
  return {
    days: Math.floor(total / 86_400),
    hours: Math.floor(total / 3600) % 24,
    minutes: Math.floor(total / 60) % 60,
    seconds: total % 60,
  };
}

/** What stands before the seconds of a lit timer: "4:", "1:04:"; from a day on "2d 03h", whole. */
export function formatElapsedLead(ms: number): string {
  const { days, hours, minutes } = splitElapsed(ms);
  if (days > 0) return `${days}d ${pad(hours)}h`;
  return hours > 0 ? `${hours}:${pad(minutes)}:` : `${minutes}:`;
}

/** The seconds of a lit timer as its two digits; null from a day on, when it shows none. */
export function elapsedSecondDigits(ms: number): { tens: number; ones: number } | null {
  const { days, seconds } = splitElapsed(ms);
  return days > 0 ? null : { tens: Math.floor(seconds / 10), ones: seconds % 10 };
}

/** A lit timer: "4:07" under an hour, "1:04:07" under a day, then "2d 03h". */
export function formatElapsed(ms: number): string {
  const digits = elapsedSecondDigits(ms);
  return `${formatElapsedLead(ms)}${digits ? `${digits.tens}${digits.ones}` : ""}`;
}

/** A timer that does not count seconds: "<1m", "12m", "1h 04m", then "2d 03h". */
export function formatElapsedMinutes(ms: number): string {
  const { days, hours, minutes } = splitElapsed(ms);
  if (days > 0) return `${days}d ${pad(hours)}h`;
  if (hours > 0) return `${hours}h ${pad(minutes)}m`;
  return minutes > 0 ? `${minutes}m` : "<1m";
}
