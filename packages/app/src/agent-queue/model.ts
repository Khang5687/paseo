import { AgentQueueCollection, type PaseoAgentQueueItem, type SyncStatus } from "@getpaseo/client";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ActiveTurnBehavior } from "@getpaseo/protocol/messages";
import {
  createHostSyncStore,
  type HostSyncConnection,
  hostRuntimeSyncHost,
  type SyncClient,
} from "@/sync";
import {
  optimisticMoveAgentQueueItem,
  optimisticPromoteAgentQueueItem,
  optimisticRemoveAgentQueueItem,
  optimisticSetAgentQueuePaused,
} from "./overlays";

type AgentQueueClient = SyncClient &
  Pick<
    DaemonClient,
    | "withdrawAgentQueueItem"
    | "promoteAgentQueueItem"
    | "moveAgentQueueItem"
    | "setAgentQueuePaused"
  >;

interface QueueContent {
  held: boolean;
  items: PaseoAgentQueueItem[];
}

export interface AgentQueueSnapshot {
  status: SyncStatus;
  /** The host waits for Send now or the next prompt before it sends these. */
  held: boolean;
  /** The error, when a failed start holds the queue. */
  heldReason: string | null;
  /** Admission order. The first row is sent next. */
  items: readonly PaseoAgentQueueItem[];
  /** Rows with a command or optimistic enqueue in flight. */
  busy: ReadonlySet<string>;
  /** Rows he is taking out of the queue, until the host has answered. */
  takingBack: ReadonlySet<string>;
}

/**
 * One agent's queue as the host holds it, with optimistic overlays for in-flight queue commands.
 */
export function createAgentQueueModel({
  serverId,
  agentId,
  initialActive,
  host = hostRuntimeSyncHost(serverId),
  lastSeen = null,
  onSeen,
}: {
  serverId: string;
  agentId: string;
  initialActive?: boolean;
  host?: HostSyncConnection<AgentQueueClient>;
  /** Shown as `stale` until the host answers, so the rows are there when the chat is drawn. */
  lastSeen?: QueueContent | null;
  /** Told every queue the host sends. */
  onSeen?: (queue: QueueContent) => void;
}) {
  const store = createHostSyncStore({
    host,
    resource: AgentQueueCollection,
    args: { agentId },
    // COMPAT(agentMessageQueue): added in v0.18.2, remove gate after 2027-06-01.
    feature: "agentMessageQueue",
    active: initialActive,
  });
  let busy: ReadonlySet<string> = new Set();
  let takingBack: ReadonlySet<string> = new Set();
  let view: { source: unknown; busy: ReadonlySet<string>; snapshot: AgentQueueSnapshot } | null =
    null;
  const listeners = new Set<() => void>();

  const getSnapshot = (): AgentQueueSnapshot => {
    const source = store.getSnapshot();
    if (view?.source !== source || view.busy !== busy) {
      const stand = source.status === "loading" && !source.data ? lastSeen : null;
      view = {
        source,
        busy,
        snapshot: {
          status: stand ? "stale" : source.status,
          held: source.data?.meta.held ?? stand?.held ?? false,
          heldReason: source.data?.meta.heldReason ?? null,
          items: source.data?.items ?? stand?.items ?? [],
          busy: mergeSets(busy, source.pending),
          takingBack,
        },
      };
    }
    return view.snapshot;
  };
  const changed = () => {
    view = null;
    for (const listener of listeners) listener();
  };

  const reportSeen = () => {
    const { status, data } = store.getSnapshot();
    if (status === "ready" && data) onSeen?.({ held: data.meta.held, items: [...data.items] });
  };

  const connected = (): AgentQueueClient => {
    const client = host.getClient();
    if (!client?.getLastServerInfoMessage()) throw new Error("Host disconnected");
    return client;
  };

  /** Runs one command per row at a time. Returns null when the row cannot take one. */
  const command = async <T>(
    messageId: string,
    run: (client: AgentQueueClient) => Promise<T>,
    takesBack = false,
  ): Promise<T | null> => {
    const snapshot = getSnapshot();
    const row = snapshot.items.find((entry) => entry.id === messageId);
    if (!row || row.state === "dispatching" || snapshot.busy.has(messageId)) return null;
    const client = connected();
    busy = new Set(busy).add(messageId);
    if (takesBack) takingBack = new Set(takingBack).add(messageId);
    changed();
    try {
      return await run(client);
    } finally {
      busy = without(busy, messageId);
      if (takesBack) takingBack = without(takingBack, messageId);
      changed();
    }
  };

  return {
    getSnapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      const unsubscribe = store.subscribe(() => {
        reportSeen();
        listener();
      });
      return () => {
        listeners.delete(listener);
        unsubscribe();
      };
    },
    setActive: store.setActive,
    retry: store.retry,
    withdraw: (
      messageId: string,
      options?: { optimistic?: boolean; restoreRunResults?: boolean },
    ) =>
      command(
        messageId,
        async (client) => {
          if (options?.optimistic) {
            const overlay = optimisticRemoveAgentQueueItem(client, agentId, messageId);
            try {
              const result = await client.withdrawAgentQueueItem(agentId, messageId);
              if (result.withdrawn) overlay.commit();
              else overlay.rollback();
              return result;
            } catch (error) {
              overlay.rollback();
              throw error;
            }
          }
          const result = await client.withdrawAgentQueueItem(agentId, messageId, {
            restoreRunResults: options?.restoreRunResults,
          });
          // The host confirmed the removal. Hide the row now so it is not pressable again
          // between this answer and the next update.
          if (result.withdrawn) optimisticRemoveAgentQueueItem(client, agentId, messageId).commit();
          return result;
        },
        true,
      ),
    promote: (messageId: string, activeTurnBehavior: ActiveTurnBehavior) =>
      command(messageId, async (client) => {
        const overlay = optimisticPromoteAgentQueueItem(client, agentId, messageId);
        try {
          const result = await client.promoteAgentQueueItem(agentId, messageId, activeTurnBehavior);
          // COMPAT(agentQueuePromoteDispatchedIds): added in v0.20.2, remove after 2027-06-01.
          // Older hosts answer `promote` without `dispatchedIds` before flushing the queue, so keep
          // the dispatching overlay until the follow-up queue update arrives.
          if (result.promoted && result.dispatchedIds === undefined) {
            overlay.commit();
          } else {
            overlay.rollback();
          }
          return result;
        } catch (error) {
          overlay.rollback();
          throw error;
        }
      }),
    /** Fork: puts the row at `toIndex` of the queue. */
    move: (messageId: string, toIndex: number) =>
      command(messageId, async (client) => {
        const overlay = optimisticMoveAgentQueueItem(client, agentId, messageId, toIndex);
        try {
          const result = await client.moveAgentQueueItem(agentId, messageId, toIndex);
          if (result.done) overlay.commit();
          else overlay.rollback();
          return result;
        } catch (error) {
          overlay.rollback();
          throw error;
        }
      }),
    /** Fork: pauses or resumes the queue. Returns whether the host has it paused now. */
    setPaused: async (paused: boolean): Promise<boolean> => {
      const client = connected();
      const overlay = optimisticSetAgentQueuePaused(client, agentId, paused);
      try {
        const result = await client.setAgentQueuePaused(agentId, paused);
        if (result === paused) overlay.commit();
        else overlay.rollback();
        return result;
      } catch (error) {
        overlay.rollback();
        throw error;
      }
    },
  };
}

function without(set: ReadonlySet<string>, value: string): ReadonlySet<string> {
  const rest = new Set(set);
  rest.delete(value);
  return rest;
}

function mergeSets(left: ReadonlySet<string>, right: ReadonlySet<string>): ReadonlySet<string> {
  if (left.size === 0) return right;
  if (right.size === 0) return left;
  const merged = new Set(left);
  for (const value of right) merged.add(value);
  return merged;
}

export type AgentQueueModel = ReturnType<typeof createAgentQueueModel>;
