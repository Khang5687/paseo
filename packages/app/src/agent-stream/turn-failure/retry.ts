import { getIncomingAgentMessage, type StreamItem, type UserMessageItem } from "@/types/stream";

/** Rows that can follow a failure without the chat having moved on. */
const ASIDES: ReadonlySet<StreamItem["kind"]> = new Set([
  "notification",
  "provider_switch",
  "todo_list",
]);

/**
 * The message a failed turn answered, or null when sending it again makes no sense: the chat went
 * on after the failure, or the turn came from another agent.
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
        return item;
      } else if (getIncomingAgentMessage(item)) {
        return null;
      }
    }
  }
  return null;
}
