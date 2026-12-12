import { AgentQueueCollection } from "@getpaseo/client";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  checkMessageDelivery,
  type DeliveryCheckClient,
  type MessageDelivery,
} from "@/composer/submission/delivery";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";

async function waitForConnectedClient(
  serverId: string,
  timeoutMs: number,
): Promise<DaemonClient | null> {
  const store = getHostRuntimeStore();
  const connected = () => {
    const client = store.getSnapshot(serverId)?.client ?? null;
    return client?.isConnected ? client : null;
  };
  const current = connected();
  if (current) return current;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe = () => {};
  const client = await new Promise<DaemonClient | null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
    unsubscribe = store.subscribe(serverId, () => {
      const next = connected();
      if (next) resolve(next);
    });
  });
  clearTimeout(timer);
  unsubscribe();
  return client;
}

function toDeliveryCheckClient(client: DaemonClient, queue: boolean): DeliveryCheckClient {
  return {
    fetchAgentTimeline: (agentId, options) => client.fetchAgentTimeline(agentId, options),
    ...(queue
      ? {
          queueHolds: async (agentId: string, messageId: string) =>
            (await client.sync(AgentQueueCollection, { agentId }).read()).byId.has(messageId),
        }
      : {}),
  };
}

/**
 * Checks, once the host is back, whether it took a message whose send lost its answer. Create it
 * before sending: it reads the end of the agent's history the app has now, and the message can
 * only be recorded after that.
 */
export function createMessageDeliveryCheck(
  serverId: string,
  agentId: string,
): (clientMessageId: string) => Promise<MessageDelivery> {
  const session = useSessionStore.getState().sessions[serverId];
  const cursor = session?.agentTimelineCursor.get(agentId);
  const since = cursor ? { epoch: cursor.epoch, seq: cursor.endSeq } : null;
  // COMPAT(agentMessageQueue): added in v0.18.2, remove gate after 2027-06-01.
  const queue = session?.serverInfo?.features?.agentMessageQueue === true;
  return (clientMessageId) =>
    checkMessageDelivery(
      {
        waitForClient: async (timeoutMs) => {
          const client = await waitForConnectedClient(serverId, timeoutMs);
          return client ? toDeliveryCheckClient(client, queue) : null;
        },
      },
      { agentId, clientMessageId, since },
    );
}
