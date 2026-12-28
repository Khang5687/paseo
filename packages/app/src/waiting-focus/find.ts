import {
  isWaitingWorkspace,
  nextWaitingWorkspace,
  type JumpTarget,
} from "@/components/sidebar/jump-targets";
import {
  listNeedsYouChats,
  openChatInput,
  withoutAnswersOnTheWay,
  type NeedsYouChat,
} from "@/needs-you/model";
import { getQuestionsOnTheWay } from "@/questions/on-the-way";
import type { NavigateToWorkspaceInput } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { nextChatByTouch, rememberStop, type WaitingStop } from "./stops";

/** The workspace as Needs you shows it now, without what he answered a moment ago. */
function findListedChat({ serverId, workspaceId }: JumpTarget): NeedsYouChat | undefined {
  const session = useSessionStore.getState().sessions[serverId];
  const workspace = session?.workspaces.get(workspaceId);
  if (!session || !workspace) return undefined;
  // Only this one: Next for you looks on every change of the session.
  const workspaces = new Map([[workspaceId, workspace]]);
  const listed = listNeedsYouChats({ [serverId]: { ...session, workspaces } });
  return withoutAnswersOnTheWay(listed, getQuestionsOnTheWay())[0];
}

/** Opens a waiting workspace at the chat that asks: the one its sidebar row stands for. */
export function findWaitingChat({ serverId, workspaceId }: JumpTarget): NavigateToWorkspaceInput {
  const chat = findListedChat({ serverId, workspaceId });
  return chat ? openChatInput(chat) : { serverId, workspaceId };
}

/**
 * Where a waiting workspace wants him: the chat its sidebar row stands for, then the others with a
 * box, permissions first, as they stop an agent, then those that wait for a command or a plain
 * reply, which have none.
 */
export function findWaitingStops({ serverId, workspaceId }: JumpTarget): WaitingStop[] {
  const chat = findListedChat({ serverId, workspaceId });
  if (!chat) return [];
  const stopAt = (agentId: string, kind: "permission" | "questions"): WaitingStop => ({
    agentId,
    box: { serverId, agentId, kind },
  });
  // One chat can hold several permissions; its next one shows once he answered the first.
  const asking = new Set(chat.permissions.map((permission) => permission.agentId));
  const withBox = [
    ...[...asking].map((agentId) => stopAt(agentId, "permission")),
    ...chat.questionGroups.map(({ agentId }) => stopAt(agentId, "questions")),
  ];
  const withoutBox = (chat.askers ?? [])
    .filter((asker) => !withBox.some(({ agentId }) => agentId === asker))
    .map((agentId) => ({ agentId, box: null }));
  const stops = [...withBox, ...withoutBox];
  const first = chat.askers?.[0];
  return [
    ...stops.filter(({ agentId }) => agentId === first),
    ...stops.filter(({ agentId }) => agentId !== first),
  ];
}

/** Whether a tap on Next for you has a chat to go to in the open workspace. */
export function asksOffScreen(open: JumpTarget, shownAgentIds: readonly string[]): boolean {
  return findWaitingStops(open).some(({ agentId }) => !shownAgentIds.includes(agentId));
}

/**
 * The next chat that waits for him, for a tap: one that is not on screen in the open workspace,
 * then the next workspace, then round again here. Null when there is none.
 */
export function goOnByTouch(input: {
  waiting: readonly JumpTarget[];
  open: JumpTarget | null;
  shownAgentIds: readonly string[];
}): NavigateToWorkspaceInput | null {
  const { waiting, open, shownAgentIds } = input;
  const stops = open && isWaitingWorkspace(waiting, open) ? findWaitingStops(open) : [];
  const nextWorkspace = nextWaitingWorkspace(waiting, open);
  const nextHere =
    nextChatByTouch(stops, shownAgentIds) ??
    (nextWorkspace ? undefined : stops.find(({ agentId }) => !shownAgentIds.includes(agentId)));
  if (open && nextHere) {
    rememberStop(nextHere.agentId);
    const { serverId, workspaceId } = open;
    const target = { kind: "agent" as const, agentId: nextHere.agentId };
    return { serverId, workspaceId, target, latest: true };
  }
  if (!nextWorkspace) return null;
  const chat = findWaitingChat(nextWorkspace);
  rememberStop(chat.target?.kind === "agent" ? chat.target.agentId : null);
  return chat;
}
