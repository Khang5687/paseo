import type { JumpTarget } from "@/components/sidebar/jump-targets";
import { listNeedsYouChats, withoutAnswersOnTheWay } from "@/needs-you/model";
import { getQuestionsOnTheWay } from "@/questions/on-the-way";
import { useSessionStore } from "@/stores/session-store";
import type { WaitingBoxAddress } from "./index";

/**
 * The box a waiting workspace wants answered, in the chat that asks: a permission first, as it
 * stops the agent. Null when it waits for a command or a plain reply, which have no box.
 */
export function findWaitingBox({ serverId, workspaceId }: JumpTarget): WaitingBoxAddress | null {
  const session = useSessionStore.getState().sessions[serverId];
  if (!session) return null;
  const chat = withoutAnswersOnTheWay(
    listNeedsYouChats({ [serverId]: session }),
    getQuestionsOnTheWay(),
  ).find((entry) => entry.workspaceId === workspaceId);
  const permission = chat?.permissions[0];
  if (permission) return { serverId, agentId: permission.agentId, kind: "permission" };
  const group = chat?.questionGroups[0];
  return group ? { serverId, agentId: group.agentId, kind: "questions" } : null;
}
