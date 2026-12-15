import { randomUUID } from "node:crypto";
import type {
  AgentMessageDelivery,
  AgentMessageReceipt,
} from "../agent/agent-messages/delivery.js";

type AgentMessage = Parameters<AgentMessageDelivery["enqueue"]>[0];

export const OWNER_DRAFT_GUIDANCE =
  "You are hidden from agents, so the message was not sent. It was left as a draft in that chat's message box for the owner, who decides whether to send it.";

export interface HiddenChatDeliveryDeps {
  /** This daemon's id: sources from another host are never this host's hidden chats. */
  serverId: string;
  isHidden(agentId: string): boolean;
  addOwnerDraft(recipientId: string, text: string): Promise<unknown>;
}

/**
 * The last gate between a hidden chat and the agents that cannot see it (docs/hidden-chats.md).
 * A hidden chat's message to a visible chat becomes a draft for the owner, and news about a
 * hidden chat (finished, errored, needs permission) never reaches a visible one. A hidden chat's
 * own subagents start hidden, so its messages reach them. Tools check earlier and answer better;
 * this keeps every other route closed too.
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
      if (source.kind === "agent-notification") {
        if (source.event === "closed") return await delivery.enqueue(message);
        return unsentReceipt(message, "");
      }
      await deps.addOwnerDraft(message.recipientId, message.text);
      return unsentReceipt(message, OWNER_DRAFT_GUIDANCE);
    },
  };
}

function unsentReceipt(message: AgentMessage, guidance: string): AgentMessageReceipt {
  return {
    status: "queued",
    messageId: message.messageId ?? randomUUID(),
    activeTurnBehavior: message.activeTurnBehavior ?? "queue",
    guidance,
    // Nothing waits behind it, so whoever awaits the dispatch moves on.
    dispatched: Promise.resolve("steered"),
  };
}
