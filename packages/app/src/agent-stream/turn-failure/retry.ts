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

/** Whether the chat says under a message its sender got back why it was refused. */
export function chatShowsRefusal(input: {
  tail: readonly StreamItem[];
  head: readonly StreamItem[];
  error: string;
}): boolean {
  let sawReason = false;
  for (const items of [input.head, input.tail]) {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index];
      if (item.kind === "user_message") {
        if (sawReason && item.returned) return true;
        sawReason = false;
      } else if (item.kind === "assistant_message") {
        const failure = readTurnFailure(item.text);
        if (failure && input.error.includes(failure.reason)) sawReason = true;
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
