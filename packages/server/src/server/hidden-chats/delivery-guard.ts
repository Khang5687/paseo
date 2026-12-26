import { randomUUID } from "node:crypto";
import type { AgentMessageDelivery } from "../agent/agent-messages/delivery.js";

export interface HiddenChatDeliveryDeps {
  /** This daemon's id: sources from another host are never this host's hidden chats. */
  serverId: string;
  isHidden(agentId: string): boolean;
}

/**
 * The last gate between a hidden chat and the agents that cannot see it (docs/hidden-chats.md).
 * A hidden chat's message to a visible chat becomes an owner relay (owner decision Q640): it reads
 * as the owner's ask and names no chat. This is the only place on this host that makes one, so no
 * caller can ask for it. News about a hidden chat (finished, errored, needs permission) never
 * reaches a visible one. A hidden chat's own subagents start hidden, so they get its messages as
 * from an agent.
 *
 * A "closed" notice passes: hiding a chat ends the subscriptions of the chats that lose sight of
 * it with that notice (AgentSubscriptions.onAgentHidden), and no visible chat can subscribe to a
 * hidden one afterwards.
 */
export function guardHiddenChatDelivery(
  delivery: AgentMessageDelivery,
  deps: HiddenChatDeliveryDeps,
): AgentMessageDelivery {
  return {
    ...delivery,
    async enqueue(message) {
      const source = message.source;
      if (
        !source ||
        (source.kind !== "agent-message" && source.kind !== "agent-notification") ||
        (source.serverId !== undefined && source.serverId !== deps.serverId) ||
        source.agentId === message.recipientId ||
        !deps.isHidden(source.agentId) ||
        deps.isHidden(message.recipientId)
      ) {
        return await delivery.enqueue(message);
      }
      if (source.kind === "agent-message") {
        return await delivery.enqueue({
          ...message,
          source: { kind: "owner-relay", agentId: source.agentId },
        });
      }
      if (source.event === "closed") return await delivery.enqueue(message);
      return {
        status: "queued",
        messageId: message.messageId ?? randomUUID(),
        activeTurnBehavior: message.activeTurnBehavior ?? "queue",
        guidance: "",
        // Nothing waits behind it, so whoever awaits the dispatch moves on.
        dispatched: Promise.resolve("steered"),
      };
    },
  };
}
