import type {
  AgentOpenQuestion,
  AgentOwnerTodo,
  AgentQuestionAnswer,
} from "@getpaseo/protocol/messages";
import { waitingCommandTodos } from "@getpaseo/protocol/owner-todo-commands";
import { isQuestionHeld } from "@getpaseo/protocol/question-hold";
import { hostSupportsFeature } from "@/runtime/host-features";
import type { SessionState, WorkspaceDescriptor } from "@/stores/session-store";
import type { PendingPermission } from "@/types/shared";
import { deriveEffectiveWorkspaceStatus } from "@/workspace-status";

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
      for (const agentId of session.threadAgents.get(workspaceId)?.agentIds ?? []) {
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

/** The C-numbers the rows name, in list order, each once: "C35", "C36". */
export function waitingCommandLabels(rows: readonly OwnerTodoRow[]): string[] {
  return [
    ...new Set(rows.flatMap((row) => (row.todo.commands ?? []).map((command) => command.label))),
  ];
}

function isWaiting(serverId: string, session: NeedsYouSessionInput, workspaceId: string): boolean {
  const workspace = session.workspaces.get(workspaceId);
  if (!workspace || workspace.background || workspace.archivingAt) return false;
  const status = deriveEffectiveWorkspaceStatus({
    serverId,
    workspace,
    workspaceAgentActivity: session.workspaceAgentActivity,
  }).status;
  return status === "needs_input";
}

/** How many chats wait on the owner, across every host. Cheap enough for the rail's number. */
export function countNeedsYouChats(
  sessions: Readonly<Record<string, NeedsYouSessionInput>>,
): number {
  let count = 0;
  for (const [serverId, session] of Object.entries(sessions)) {
    for (const workspaceId of session.workspaces.keys()) {
      if (isWaiting(serverId, session, workspaceId)) count += 1;
    }
  }
  return count;
}

/**
 * Every chat waiting on the owner, on every host, the one that waited longest first (owner
 * decision Q91). A chat waits when its sidebar row is `needs_input`: a pending permission or
 * question box, open ❓ questions, a to-do with a command to run (Q532), or a reply that ends in a
 * question. Each entry carries the cards it can be answered with; a chat with none is answered in
 * the chat itself.
 */
export function listNeedsYouChats(
  sessions: Readonly<Record<string, NeedsYouSessionInput>>,
): NeedsYouChat[] {
  const chats: NeedsYouChat[] = [];
  for (const [serverId, session] of Object.entries(sessions)) {
    for (const [workspaceId, workspace] of session.workspaces) {
      if (!isWaiting(serverId, session, workspaceId)) continue;
      const agentIds = session.threadAgents.get(workspaceId)?.agentIds ?? [];
      const inChat = new Set(agentIds);
      chats.push({
        key: `${serverId}:${workspaceId}`,
        serverId,
        workspaceId,
        projectId: workspace.projectId,
        projectName: workspace.projectCustomName ?? workspace.projectDisplayName ?? null,
        title: workspace.title ?? workspace.name,
        waitingSince: workspace.statusEnteredAt?.getTime() ?? null,
        questionGroups: agentIds.flatMap((agentId) => {
          const questions = (session.agents.get(agentId)?.openQuestions ?? []).filter(
            (question) => !isQuestionHeld(question),
          );
          return questions.length > 0 ? [{ agentId, questions }] : [];
        }),
        permissions: [...session.pendingPermissions.values()].filter((permission) =>
          inChat.has(permission.agentId),
        ),
        waitingCommands: hostSupportsFeature(session.serverInfo, "ownerTodoCommands")
          ? [
              ...new Set(
                agentIds.flatMap((agentId) =>
                  waitingCommandTodos(session.agents.get(agentId)?.ownerTodos).flatMap((todo) =>
                    (todo.commands ?? []).map((command) => command.label),
                  ),
                ),
              ),
            ]
          : [],
      });
    }
  }
  return chats.sort(compareWaitingSince);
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
      const held = (session.threadAgents.get(workspaceId)?.agentIds ?? []).flatMap((agentId) =>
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
