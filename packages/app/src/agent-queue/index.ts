import { lastSeenKey, type LastSeenQueue, useLastSeenStore } from "@/composer/last-seen/store";
import { useSessionStore } from "@/stores/session-store";
import { useActivatedStore } from "@/sync";
import { createAgentQueueModel, type AgentQueueModel, type AgentQueueSnapshot } from "./model";

export type { AgentQueueModel, AgentQueueSnapshot } from "./model";
export { optimisticEnqueueAgentMessage, optimisticMoveAgentQueueItem } from "./overlays";

/** The rows this chat's queue had when it was last on screen, unless the agent has sent them since. */
function readLastSeenQueue(serverId: string, agentId: string): LastSeenQueue | null {
  const queue = useLastSeenStore.getState().chats[lastSeenKey(serverId, agentId)]?.queue;
  if (!queue) return null;
  const status = useSessionStore.getState().sessions[serverId]?.agents.get(agentId)?.status;
  // An idle agent keeps only a queue on hold; it takes the rest at once.
  return status === "idle" && !queue.held ? null : queue;
}

/** Observes one agent's queue while the caller is mounted in a visible panel. */
export function useAgentQueue(
  serverId: string,
  agentId: string,
): { model: AgentQueueModel; queue: AgentQueueSnapshot } {
  const { store, snapshot } = useActivatedStore(JSON.stringify([serverId, agentId]), (active) =>
    createAgentQueueModel({
      serverId,
      agentId,
      initialActive: active,
      lastSeen: readLastSeenQueue(serverId, agentId),
      onSeen: (queue) =>
        useLastSeenStore.getState().save(lastSeenKey(serverId, agentId), { queue }),
    }),
  );
  return { model: store, queue: snapshot };
}
