import type { JumpTarget } from "@/components/sidebar/jump-targets";
import { listNeedsYouChats, withoutAnswersOnTheWay } from "@/needs-you/model";
import { getQuestionsOnTheWay } from "@/questions/on-the-way";
import { useSessionStore } from "@/stores/session-store";
import type { WaitingBoxAddress } from "./index";

/**
 * The boxes a waiting workspace wants answered, in the chats that ask: permissions first, as they
 * stop an agent. None when it waits for a command or a plain reply, which have no box.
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
  return [
    ...[...asking].map((agentId) => ({ serverId, agentId, kind: "permission" as const })),
    ...chat.questionGroups.map(({ agentId }) => ({
      serverId,
      agentId,
      kind: "questions" as const,
    })),
  ];
}
