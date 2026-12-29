import { OWNER_RELAY_SENDER } from "@getpaseo/protocol/agent-message";
import type { QueuedAgentMessagePayload, QueuedMessageSender } from "@getpaseo/protocol/messages";
import { AgentQueueCollection, type AgentQueueMeta } from "@getpaseo/protocol/sync/resources";
import type {
  AgentMessageDelivery,
  PersistedQueuedMessage,
} from "../agent/agent-messages/index.js";
import { createMemoryCollectionBackend, type MemoryCollectionBackend } from "../sync/index.js";

export type AgentQueueBackend = MemoryCollectionBackend<
  { agentId: string },
  QueuedAgentMessagePayload,
  AgentQueueMeta
>;

function toQueuedMessageSender(source: PersistedQueuedMessage["source"]): QueuedMessageSender {
  if (!source) return { kind: "user" };
  switch (source.kind) {
    case "agent-message":
      return {
        kind: "agent_message",
        agentId: source.agentId,
        ...(source.serverId ? { serverId: source.serverId } : {}),
        ...(source.title ? { title: source.title } : {}),
      };
    case "owner-relay":
      return {
        kind: "agent_message",
        agentId: OWNER_RELAY_SENDER.id,
        title: OWNER_RELAY_SENDER.title,
        ownerRelay: source.agentId ? { agentId: source.agentId } : {},
      };
    case "agent-notification":
      return {
        kind: "agent_notification",
        agentId: source.agentId,
        ...(source.serverId ? { serverId: source.serverId } : {}),
        ...(source.title ? { title: source.title } : {}),
        event: source.event,
      };
    case "command-ended":
      return {
        kind: "agent_message",
        agentId: "command",
        title: source.title,
        commandEnded: {},
      };
    case "change-request-update":
      return {
        kind: "change_request_update",
        url: source.url,
      };
  }
}

export function toQueuedAgentMessagePayload(
  record: PersistedQueuedMessage,
): QueuedAgentMessagePayload {
  return {
    id: record.id,
    seq: record.seq,
    enqueuedAt: record.enqueuedAt,
    text: record.text,
    ...(record.attachments.length > 0 ? { attachments: record.attachments } : {}),
    ...(record.providerSwitch ? { providerSwitch: record.providerSwitch } : {}),
    sender: toQueuedMessageSender(record.source),
    held: record.held,
    state: record.state,
  };
}

/**
 * The agent queue as a synced collection. Queue changes re-read only partitions someone
 * subscribes to; the rest are marked stale and re-read when a client returns.
 */
export function createAgentQueueBackend(options: {
  agentMessages: Pick<AgentMessageDelivery, "list" | "onChange">;
  onError?: (error: unknown, args: { agentId: string }) => void;
}): AgentQueueBackend {
  const { agentMessages } = options;
  return createMemoryCollectionBackend({
    resource: AgentQueueCollection,
    read: async ({ agentId }) => {
      const { items, ...meta } = await agentMessages.list(agentId);
      return { items: items.map(toQueuedAgentMessagePayload), meta };
    },
    onChange: (notify) => agentMessages.onChange((agentId) => notify({ agentId })),
    onError: options.onError,
  });
}
