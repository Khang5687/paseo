import { AppState } from "react-native";
import { AgentQueueCollection } from "@getpaseo/client";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  checkMessageDelivery,
  type DeliveryCheckClient,
  type MessageDelivery,
} from "@/composer/submission/delivery";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { fetchAgentTimelineOnce } from "@/timeline/fetch-agent-timeline-once";

/**
 * Resolves with the host's client once it is connected, or null when it stays away for
 * `timeoutMs` while the app is on screen. The wait starts over after the app was in the
 * background: a phone back from a pocket must get the chance to reconnect before a send fails.
 */
export async function waitForConnectedClient(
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
  let leftScreen = false;
  let unsubscribe = () => {};
  const appState = AppState.addEventListener("change", (state) => {
    if (state !== "active") leftScreen = true;
  });
  // Executor form: no shipped app code relies on Promise.withResolvers under Hermes.
  const client = await new Promise<DaemonClient | null>((resolve) => {
    const arm = () => {
      timer = setTimeout(() => {
        // Due while the app is away, or the moment it is back: start over.
        if (leftScreen || AppState.currentState !== "active") {
          leftScreen = AppState.currentState !== "active";
          arm();
          return;
        }
        resolve(null);
      }, timeoutMs);
    };
    unsubscribe = store.subscribe(serverId, () => {
      const next = connected();
      if (next) resolve(next);
    });
    arm();
  });
  clearTimeout(timer);
  unsubscribe();
  appState.remove();
  return client;
}

export function toDeliveryCheckClient(client: DaemonClient, serverId: string): DeliveryCheckClient {
  // COMPAT(agentMessageQueue): added in v0.18.2, remove gate after 2027-06-01.
  const queue =
    useSessionStore.getState().sessions[serverId]?.serverInfo?.features?.agentMessageQueue === true;
  return {
    fetchAgentTimeline: (agentId, options) => fetchAgentTimelineOnce(client, agentId, options),
    ...(queue
      ? {
          queueHolds: async (agentId: string, messageId: string) =>
            (await client.sync(AgentQueueCollection, { agentId }).read()).byId.has(messageId),
        }
      : {}),
  };
}

/** The connected client to repeat a send with, when its host runs a message id only once. */
export function getResendClient(serverId: string): DaemonClient | null {
  const client = getHostRuntimeStore().getSnapshot(serverId)?.client ?? null;
  // COMPAT(agentRequestReceipts): added in v0.8.0, remove gate after 2027-03-05.
  const runsOnce = client?.getLastServerInfoMessage()?.features?.agentRequestReceipts === true;
  return client?.isConnected && runsOnce ? client : null;
}

/** The end of the agent's history the app has now; a message sent next is recorded after it. */
export function readDeliveryCursor(
  serverId: string,
  agentId: string,
): { epoch: string; seq: number } | null {
  const cursor = useSessionStore.getState().sessions[serverId]?.agentTimelineCursor.get(agentId);
  return cursor ? { epoch: cursor.epoch, seq: cursor.endSeq } : null;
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
  const since = readDeliveryCursor(serverId, agentId);
  return (clientMessageId) =>
    checkMessageDelivery(
      {
        waitForClient: async (timeoutMs) => {
          const client = await waitForConnectedClient(serverId, timeoutMs);
          return client ? toDeliveryCheckClient(client, serverId) : null;
        },
      },
      { agentId, clientMessageId, since },
    );
}
