import type { JumpTarget } from "@/components/sidebar/jump-targets";
import { listNeedsYouChats, openChatInput, withoutAnswersOnTheWay } from "@/needs-you/model";
import { getQuestionsOnTheWay } from "@/questions/on-the-way";
import type { NavigateToWorkspaceInput } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import type { WaitingBoxAddress } from "./index";

/** Opens a waiting workspace at the chat that asks: the one its sidebar row stands for. */
export function findWaitingChat({ serverId, workspaceId }: JumpTarget): NavigateToWorkspaceInput {
  const session = useSessionStore.getState().sessions[serverId];
  const chat =
    session &&
    listNeedsYouChats({ [serverId]: session }).find((entry) => entry.workspaceId === workspaceId);
  return chat ? openChatInput(chat) : { serverId, workspaceId };
}

/**
 * The boxes a waiting workspace wants answered: those of the chat its sidebar row stands for, then
 * the others. In each, permissions come first, as they stop an agent. None when it waits for a
 * command or a plain reply, which have no box.
 */
export function findWaitingBoxes({ serverId, workspaceId }: JumpTarget): WaitingBoxAddress[] {
  const session = useSessionStore.getState().sessions[serverId];
  if (!session) return [];
  const chat = withoutAnswersOnTheWay(
    listNeedsYouChats({ [serverId]: session }),
    getQuestionsOnTheWay(),
  ).find((entry) => entry.workspaceId === workspaceId);
  if (!chat) return [];
  // One chat can hold several permissions; its next one shows once he answered the first.
  const asking = new Set(chat.permissions.map((permission) => permission.agentId));
  const boxes: WaitingBoxAddress[] = [
    ...[...asking].map((agentId) => ({ serverId, agentId, kind: "permission" as const })),
    ...chat.questionGroups.map(({ agentId }) => ({
      serverId,
      agentId,
      kind: "questions" as const,
    })),
  ];
  const isAsker = (box: WaitingBoxAddress) => box.agentId === chat.askingAgentId;
  return [...boxes.filter(isAsker), ...boxes.filter((box) => !isAsker(box))];
}
