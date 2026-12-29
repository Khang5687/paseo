import type {
  AgentOpenQuestion,
  AgentOwnerTodo,
  AgentOwnerTodoCommand,
  AgentQuestionAnswer,
} from "@getpaseo/protocol/messages";
import { waitingCommandTodos } from "@getpaseo/protocol/owner-todo-commands";
import { isQuestionHeld } from "@getpaseo/protocol/question-hold";
import type { HostReach } from "@/hosts/host-reach";
import { answerKey } from "@/questions/answer-store";
import { hostSupportsFeature } from "@/runtime/host-features";
import type { NavigateToWorkspaceInput } from "@/stores/navigation-active-workspace-store";
import type { SessionState, WorkspaceDescriptor } from "@/stores/session-store";
import type { PendingPermission } from "@/types/shared";
import { isWorkspaceActivityRoot } from "@/utils/workspace-agent-activity";
import { deriveEffectiveWorkspaceStatus } from "@/workspace-status";
import { listAskers } from "@/workspace-status/asking-chats";
import { commandName, pendingCommands } from "./command-steps";

/** The parts of a host's session Needs you reads. */
export type NeedsYouSessionInput = Pick<
  SessionState,
  | "workspaces"
  | "workspaceAgentActivity"
  | "threadAgents"
  | "agents"
  | "pendingPermissions"
  | "serverInfo"
>;

/** One agent's open ❓ questions inside a waiting chat, without the ones it holds. */
export interface NeedsYouQuestionGroup {
  agentId: string;
  questions: readonly AgentOpenQuestion[];
}

/** A chat (a sidebar workspace row) that waits on the owner. */
export interface NeedsYouChat {
  key: string;
  serverId: string;
  workspaceId: string;
  /** The host-local project, so the rail can peek at one project's waiting chats; null for a
   *  chat in no project. */
  projectId: string | null;
  projectName: string | null;
  title: string;
  /** When the chat started waiting, in ms; null when the host did not say. */
  waitingSince: number | null;
  questionGroups: NeedsYouQuestionGroup[];
  permissions: PendingPermission[];
  /**
   * The C-numbers its to-dos wait on you to run (`features.ownerTodoCommands`), in list order.
   * They are run from "Your to-dos", not from a card here.
   */
  waitingCommands: string[];
  /** Who asks. The sidebar row's mark stands for the first; "Open chat" goes there. */
  askers?: string[];
  /** What each of `waitingCommands` does, or its C-number; absent when it waits on none. */
  waitingCommandNames?: string[];
  /** He is typing here, or a card holds words he has not sent: the chat keeps its place. */
  inHand?: true;
  /** It stopped waiting (its agent went to work) and is listed only because it is in his hand. */
  kept?: true;
}

/** A chat whose agent holds questions for later: one gray line at the bottom of Needs you. */
export interface HeldQuestionsChat {
  key: string;
  serverId: string;
  workspaceId: string;
  projectName: string | null;
  title: string;
  count: number;
  /** The newest hold's reason; empty when the agent gave none. */
  reason: string;
}

/** The answer a card shows for one question; see `useAnswerFor`. */
export type AnswerFor = (
  serverId: string,
  agentId: string,
  question: AgentOpenQuestion,
) => AgentQuestionAnswer | undefined;

/** Names one question across hosts and agents: `serverId:agentId:questionId`. */
export function questionKey(serverId: string, agentId: string, questionId: string): string {
  return `${serverId}:${agentId}:${questionId}`;
}

/**
 * Where "Open chat" goes: a chat can hold several agents, so to the one its sidebar row names, at
 * the end of its chat, where the question or the command is. Else to one that has a card here.
 */
export function openChatInput(
  chat: Pick<
    NeedsYouChat,
    "serverId" | "workspaceId" | "questionGroups" | "permissions" | "askers"
  >,
): NavigateToWorkspaceInput {
  const agentId =
    chat.askers?.[0] ?? chat.questionGroups[0]?.agentId ?? chat.permissions[0]?.agentId;
  return {
    serverId: chat.serverId,
    workspaceId: chat.workspaceId,
    latest: true,
    ...(agentId ? { target: { kind: "agent", agentId } } : {}),
  };
}

/** "Project › chat"; a chat in no project shows its title alone. */
export function chatLabel(
  chat: { projectName: string | null; title: string },
  separator = " › ",
): string {
  return chat.projectName ? `${chat.projectName}${separator}${chat.title}` : chat.title;
}

/** The parts of a host's session the to-do list reads. */
export type OwnerTodoSessionInput = Pick<
  SessionState,
  "workspaces" | "threadAgents" | "agents" | "serverInfo"
>;

/** One of the owner's to-dos on Needs you, with the chat it came from. */
export interface OwnerTodoRow {
  key: string;
  serverId: string;
  workspaceId: string;
  agentId: string;
  projectName: string | null;
  title: string;
  /** The agent's folder: an untagged command runs there, as the chat's Run does. */
  cwd: string;
  todo: AgentOwnerTodo;
}

/**
 * Every to-do the owner has in any chat, on every host (owner decision Q277), the one listed
 * longest ago first. A to-do that names a C-number command makes its chat wait like a question
 * (Q532, on hosts with `features.ownerTodoCommands`; the host sets the chat's status); one with no
 * command never does.
 */
export function listOwnerTodos(
  sessions: Readonly<Record<string, OwnerTodoSessionInput>>,
): OwnerTodoRow[] {
  const rows: OwnerTodoRow[] = [];
  for (const [serverId, session] of Object.entries(sessions)) {
    if (!hostSupportsFeature(session.serverInfo, "ownerTodos")) continue;
    for (const [workspaceId, workspace] of session.workspaces) {
      if (workspace.background || workspace.archivingAt) continue;
      for (const agentId of askingAgentIds(session, workspaceId)) {
        const agent = session.agents.get(agentId);
        for (const todo of agent?.ownerTodos ?? []) {
          rows.push(toOwnerTodoRow({ serverId, workspaceId, agentId, workspace, agent, todo }));
        }
      }
    }
  }
  // Stable: one reply's items keep the order the agent wrote them in.
  return rows.sort((a, b) => a.todo.listedAt.localeCompare(b.todo.listedAt));
}

/**
 * The to-dos in play, and the old ones, which no reply has listed for 7 days and which every list
 * folds away at its bottom (owner decision Q643). The host decides which are old.
 */
export function splitOldTodos(rows: readonly OwnerTodoRow[]): {
  current: OwnerTodoRow[];
  old: OwnerTodoRow[];
} {
  return {
    current: rows.filter((row) => !row.todo.old),
    old: rows.filter((row) => row.todo.old),
  };
}

/**
 * The to-dos one chat waits on you to run (owner decision Q577): the ones that name a command, by
 * the same rule the host uses to turn the chat's dot purple. Shown on the chat's "Waiting on you"
 * line; plain to-dos never make a chat wait, so they stay on Needs you only.
 */
export function listChatWaitingCommandTodos(input: {
  serverId: string;
  workspaceId: string;
  agentId: string;
  /** The host has `features.ownerTodoCommands`; without it command to-dos never wait. */
  hostWaitsOnCommands: boolean;
  workspace: WorkspaceDescriptor | undefined;
  agent: { cwd?: string; ownerTodos?: readonly AgentOwnerTodo[] } | undefined;
}): OwnerTodoRow[] {
  const { serverId, workspaceId, agentId, workspace, agent } = input;
  if (!input.hostWaitsOnCommands) return [];
  if (!workspace || workspace.background || workspace.archivingAt) return [];
  return waitingCommandTodos(agent?.ownerTodos).map((todo) =>
    toOwnerTodoRow({ serverId, workspaceId, agentId, workspace, agent, todo }),
  );
}

function toOwnerTodoRow(input: {
  serverId: string;
  workspaceId: string;
  agentId: string;
  workspace: WorkspaceDescriptor;
  agent: { cwd?: string } | undefined;
  todo: AgentOwnerTodo;
}): OwnerTodoRow {
  const { serverId, workspaceId, agentId, workspace, agent, todo } = input;
  return {
    key: `${serverId}:${agentId}:${todo.id}`,
    serverId,
    workspaceId,
    agentId,
    projectName: workspace.projectCustomName ?? workspace.projectDisplayName ?? null,
    title: workspace.title ?? workspace.name,
    cwd: agent?.cwd ?? workspace.workspaceDirectory,
    todo,
  };
}

/**
 * The chat's agents that may ask the owner for something. One on hold asks for nothing until it is
 * resumed (docs/pause.md); its questions and to-dos stay readable in the chat itself. A hidden one
 * reports to the agent that started it.
 */
function askingAgentIds(
  session: Pick<SessionState, "agents" | "threadAgents">,
  workspaceId: string,
): string[] {
  return (session.threadAgents.get(workspaceId)?.agentIds ?? []).filter((agentId) => {
    const agent = session.agents.get(agentId);
    return !agent?.pausedBy && !agent?.background;
  });
}

/** Since when the chat waits on the owner (null when nobody said); undefined when it does not. */
function waitsSince(
  serverId: string,
  session: NeedsYouSessionInput,
  workspaceId: string,
): Date | null | undefined {
  const workspace = session.workspaces.get(workspaceId);
  if (!workspace || workspace.background || workspace.archivingAt) return undefined;
  const { status, enteredAt } = deriveEffectiveWorkspaceStatus({
    serverId,
    workspace,
    workspaceAgentActivity: session.workspaceAgentActivity,
  });
  if (status === "needs_input") return enteredAt;
  // A chat has one status, and an unread error wins over open questions there: its dot is red.
  // What it asks waits on him all the same.
  const failedAsking =
    status === "failed" &&
    (openQuestionGroups(session, workspaceId).length > 0 ||
      waitingCommandsOf(session, workspaceId).length > 0);
  return failedAsking ? enteredAt : undefined;
}

function openQuestionGroups(
  session: NeedsYouSessionInput,
  workspaceId: string,
): NeedsYouQuestionGroup[] {
  return askingAgentIds(session, workspaceId).flatMap((agentId) => {
    const questions = (session.agents.get(agentId)?.openQuestions ?? []).filter(
      (question) => !isQuestionHeld(question),
    );
    return questions.length > 0 ? [{ agentId, questions }] : [];
  });
}

function waitingCommandsOf(
  session: NeedsYouSessionInput,
  workspaceId: string,
): AgentOwnerTodoCommand[] {
  if (!hostSupportsFeature(session.serverInfo, "ownerTodoCommands")) return [];
  return pendingCommands(
    askingAgentIds(session, workspaceId).flatMap(
      (agentId) => session.agents.get(agentId)?.ownerTodos ?? [],
    ),
  );
}

/** The chats the sidebar row's mark stands for, in its order, so both lead to the same one. */
function askersOf(session: NeedsYouSessionInput, workspaceId: string): string[] {
  const askers = listAskers(session, workspaceId);
  if (askers.length > 0) return askers;
  // A failed chat's row is red, for its error; the command it left still waits on him.
  if (!hostSupportsFeature(session.serverInfo, "ownerTodoCommands")) return [];
  return askingAgentIds(session, workspaceId).filter((agentId) => {
    const agent = session.agents.get(agentId);
    return (
      agent !== undefined &&
      isWorkspaceActivityRoot(agent, session.agents) &&
      waitingCommandTodos(agent.ownerTodos).length > 0
    );
  });
}

/** When the newest of the questions was asked, in ms. */
function lastAskedAt(groups: readonly NeedsYouQuestionGroup[]): number | null {
  const times = groups.flatMap((group) =>
    group.questions.map((question) => Date.parse(question.askedAt)),
  );
  const newest = Math.max(...times.filter((time) => !Number.isNaN(time)));
  return Number.isFinite(newest) ? newest : null;
}

/** How many chats wait on the owner, across every host. Cheap enough for the rail's number. */
export function countNeedsYouChats(
  sessions: Readonly<Record<string, NeedsYouSessionInput>>,
): number {
  let count = 0;
  for (const [serverId, session] of Object.entries(sessions)) {
    for (const workspaceId of session.workspaces.keys()) {
      if (waitsSince(serverId, session, workspaceId) !== undefined) count += 1;
    }
  }
  return count;
}

/**
 * Every chat waiting on the owner, on every host, the one that waited longest first (owner
 * decision Q91). A chat waits when its sidebar row is `needs_input`: a pending permission or
 * question box, open ❓ questions, a to-do with a command to run (Q532), or a reply that ends in a
 * question; or when it failed with questions or commands still open. Each entry carries the cards
 * it can be answered with; a chat with none is answered in the chat itself.
 *
 * With `isInHand`, a chat whose agent went back to work stays listed (`kept`) while he is busy
 * with one of its open questions, so the card he types in never leaves under his fingers.
 */
export function listNeedsYouChats(
  sessions: Readonly<Record<string, NeedsYouSessionInput>>,
  isInHand?: (serverId: string, agentId: string, question: AgentOpenQuestion) => boolean,
): NeedsYouChat[] {
  const chats: NeedsYouChat[] = [];
  for (const [serverId, session] of Object.entries(sessions)) {
    for (const [workspaceId, workspace] of session.workspaces) {
      if (workspace.background || workspace.archivingAt) continue;
      const since = waitsSince(serverId, session, workspaceId);
      const waiting = since !== undefined;
      if (!waiting && !isInHand) continue;
      const questionGroups = openQuestionGroups(session, workspaceId);
      const inHand = questionGroups.some((group) =>
        group.questions.some((question) => isInHand?.(serverId, group.agentId, question)),
      );
      if (!waiting && !inHand) continue;
      const inChat = new Set(askingAgentIds(session, workspaceId));
      const commands = waitingCommandsOf(session, workspaceId);
      const askers = askersOf(session, workspaceId);
      chats.push({
        key: `${serverId}:${workspaceId}`,
        serverId,
        workspaceId,
        projectId: workspace.projectId,
        projectName: workspace.projectCustomName ?? workspace.projectDisplayName ?? null,
        title: workspace.title ?? workspace.name,
        waitingSince: waiting ? (since?.getTime() ?? null) : lastAskedAt(questionGroups),
        questionGroups,
        permissions: [...session.pendingPermissions.values()].filter((permission) =>
          inChat.has(permission.agentId),
        ),
        ...(askers.length > 0 ? { askers } : {}),
        waitingCommands: commands.map((command) => command.label),
        ...(commands.length > 0 ? { waitingCommandNames: commands.map(commandName) } : {}),
        ...(inHand ? { inHand } : {}),
        ...(waiting ? {} : { kept: true }),
      });
    }
  }
  return chats.sort(compareWaitingSince);
}

/**
 * The chats without the questions whose answers wait on this device for their host. A chat with
 * nothing else to ask leaves the list; its host still counts it as waiting until it is back.
 * `onTheWay` holds the cards by `answerKey`.
 */
export function withoutAnswersOnTheWay(
  chats: NeedsYouChat[],
  onTheWay: ReadonlySet<string>,
): NeedsYouChat[] {
  if (onTheWay.size === 0) return chats;
  return chats.flatMap((chat) => {
    const questionGroups = chat.questionGroups.flatMap((group) => {
      const questions = group.questions.filter(
        (question) => !onTheWay.has(answerKey(chat.serverId, group.agentId, question.id)),
      );
      return questions.length > 0 ? [{ ...group, questions }] : [];
    });
    if (questionGroups.length > 0 || chat.questionGroups.length === 0) {
      return [withoutAnsweredAskers({ ...chat, questionGroups }, chat)];
    }
    const asksMore = chat.permissions.length > 0 || chat.waitingCommands.length > 0;
    return asksMore ? [withoutAnsweredAskers({ ...chat, questionGroups }, chat)] : [];
  });
}

/** Once he answered all an agent asked, "Open chat" goes on to the next one that asks. */
function withoutAnsweredAskers(chat: NeedsYouChat, before: NeedsYouChat): NeedsYouChat {
  const cards = [...chat.questionGroups, ...chat.permissions];
  const isAnswered = (asker: string) =>
    before.questionGroups.some(({ agentId }) => agentId === asker) &&
    !cards.some(({ agentId }) => agentId === asker);
  const left = chat.askers?.filter((asker) => !isAnswered(asker)) ?? [];
  // Nobody and no card left: what still waits is a command of an agent he answered.
  return left.length > 0 || cards.length > 0 ? { ...chat, askers: left } : chat;
}

/** Since when each shown chat waits, as the page last placed it. */
export type ChatPlaces = ReadonlyMap<string, number | null>;

/**
 * Keeps the chat he is answering where it is: a new question or a new turn moves its "waiting
 * since", which would slide the card away under his finger. It takes its new place once he sends
 * or clears his words. Returns the list to show and the places to pass in next time.
 */
export function holdPlaces(
  chats: readonly NeedsYouChat[],
  places: ChatPlaces,
): { chats: NeedsYouChat[]; places: ChatPlaces } {
  const held = chats.map((chat) => {
    const since = chat.inHand ? places.get(chat.key) : undefined;
    return since === undefined || since === chat.waitingSince
      ? chat
      : { ...chat, waitingSince: since };
  });
  held.sort(compareWaitingSince);
  return { chats: held, places: new Map(held.map((chat) => [chat.key, chat.waitingSince])) };
}

/** One host as the chat list sees it. */
export interface ListedHost {
  label: string;
  reach: HostReach;
  /** Its chats arrived on this connection. */
  listed: boolean;
}

export interface ChatListState {
  /** What an empty list says; null when it cannot say more than which hosts are away. */
  whenEmpty: "loading" | "nothingWaits" | null;
  /** Hosts whose chats may be missing or old. */
  away: string[];
}

/** An empty list means "nothing waits on you" only once every host sent its chats. */
export function chatListState(
  hosts: readonly ListedHost[],
  hostListLoaded: boolean,
): ChatListState {
  const loading =
    !hostListLoaded ||
    hosts.some(({ reach, listed }) => reach === "opening" || (reach === "here" && !listed));
  const away = hosts.filter(({ reach }) => reach === "away").map(({ label }) => label);
  if (loading) return { whenEmpty: "loading", away };
  return { whenEmpty: away.length === 0 ? "nothingWaits" : null, away };
}

/**
 * Every chat whose agents hold questions for later (owner decision Q244). Held questions are not
 * cards and do not count, so a chat that only holds is not waiting; Needs you still names it in
 * one gray line, so the questions coming back are not a surprise.
 */
export function listHeldQuestionChats(
  sessions: Readonly<Record<string, NeedsYouSessionInput>>,
): HeldQuestionsChat[] {
  const chats: HeldQuestionsChat[] = [];
  for (const [serverId, session] of Object.entries(sessions)) {
    for (const [workspaceId, workspace] of session.workspaces) {
      if (workspace.background || workspace.archivingAt) continue;
      const held = askingAgentIds(session, workspaceId).flatMap((agentId) =>
        (session.agents.get(agentId)?.openQuestions ?? []).filter(isQuestionHeld),
      );
      if (held.length === 0) continue;
      const latest = held.reduce((newest, question) =>
        (question.hold?.heldAt ?? "") > (newest.hold?.heldAt ?? "") ? question : newest,
      );
      chats.push({
        key: `${serverId}:${workspaceId}`,
        serverId,
        workspaceId,
        projectName: workspace.projectCustomName ?? workspace.projectDisplayName ?? null,
        title: workspace.title ?? workspace.name,
        count: held.length,
        reason: latest.hold?.reason ?? "",
      });
    }
  }
  return chats.sort((a, b) => a.key.localeCompare(b.key));
}

function compareWaitingSince(a: NeedsYouChat, b: NeedsYouChat): number {
  if (a.waitingSince === b.waitingSince) return a.key.localeCompare(b.key);
  if (a.waitingSince === null) return 1;
  if (b.waitingSince === null) return -1;
  return a.waitingSince - b.waitingSince;
}
