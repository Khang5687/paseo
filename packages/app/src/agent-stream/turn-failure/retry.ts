import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { getIncomingAgentMessage, type StreamItem, type UserMessageItem } from "@/types/stream";
import { readTurnFailure } from "@/types/turn-failure";

/** Rows that can follow a failure without the chat having moved on. */
const ASIDES: ReadonlySet<StreamItem["kind"]> = new Set([
  "notification",
  "provider_switch",
  "todo_list",
]);

/**
 * The message a failed turn answered, or null when there is none to send again: the chat went on
 * after the failure, the turn came from another agent, or the message went back to its sender. A
 * second way to send that one again would send it twice.
 */
export function findRetryMessage(input: {
  tail: readonly StreamItem[];
  head: readonly StreamItem[];
  failureId: string;
}): UserMessageItem | null {
  let sawFailure = false;
  for (const items of [input.head, input.tail]) {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index];
      if (!sawFailure) {
        if (item.id === input.failureId) sawFailure = true;
        else if (!ASIDES.has(item.kind)) return null;
      } else if (item.kind === "user_message") {
        return item.returned ? null : item;
      } else if (getIncomingAgentMessage(item)) {
        return null;
      }
    }
  }
  return null;
}

/** Whether the chat shows this message as given back to its sender, with the reason under it. */
export function chatShowsRefusal(input: {
  tail: readonly StreamItem[];
  head: readonly StreamItem[];
  messageId: string;
}): boolean {
  let hasReason = false;
  for (const items of [input.head, input.tail]) {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index];
      if (item.kind === "user_message") {
        if (item.clientMessageId === input.messageId || item.messageId === input.messageId) {
          return hasReason && item.returned === true;
        }
        hasReason = false;
      } else if (item.kind === "assistant_message" && readTurnFailure(item.text)) {
        hasReason = true;
      }
    }
  }
  return false;
}

/**
 * Sends the refused message itself when it still waits in the host's queue. A copy beside it would
 * reach the agent twice.
 */
// COMPAT(refusedQueuedPromptRow): added in v0.22.4, remove after 2027-06-27. Newer hosts show a
// queued message in the chat only once it went out, so no failure there answers a waiting one.
export async function sendFromQueue(
  client: Pick<DaemonClient, "promoteAgentQueueItem">,
  agentId: string,
  message: Pick<UserMessageItem, "clientMessageId">,
): Promise<boolean> {
  if (!message.clientMessageId) return false;
  const result = await client.promoteAgentQueueItem(agentId, message.clientMessageId, "steer");
  return result.promoted || result.reason === "already_dispatching";
}
