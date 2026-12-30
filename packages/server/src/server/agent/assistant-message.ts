import { continuesAssistantReply } from "@getpaseo/protocol/timeline-turn";
import type { AgentTimelineItem } from "./agent-sdk-types.js";
import type { AgentTimelineRow } from "./agent-timeline-store-types.js";

type MessageRow = Pick<AgentTimelineRow, "item" | "turnId">;
type AssistantMessage = Extract<AgentTimelineItem, { type: "assistant_message" }>;

/** Applies to replayed history as well. */
export function continuesAssistantMessage(previous: MessageRow, next: MessageRow): boolean {
  return (
    previous.item.type === "assistant_message" &&
    next.item.type === "assistant_message" &&
    continuesAssistantReply(
      { turnId: previous.turnId, messageId: previous.item.messageId },
      { turnId: next.turnId, messageId: next.item.messageId },
    )
  );
}

export function lastAssistantMessageText(
  rows: readonly MessageRow[],
  turnId?: string,
): string | null {
  function* newestFirst() {
    const start =
      turnId === undefined
        ? rows.length - 1
        : rows.findLastIndex(
            (row) => row.turnId === turnId && row.item.type === "assistant_message",
          );
    for (let index = start; index >= 0; index--) yield rows[index];
  }
  return readLastAssistantMessage(newestFirst());
}

/** The row order lets durable backends load text only for chunks in the selected reply. */
export function readLastAssistantMessage<Row extends MessageRow>(
  newestFirst: Iterable<Row>,
  readText: (row: Row, item: AssistantMessage) => string = (_row, item) => item.text,
): string | null {
  const chunks: string[] = [];
  let next: { item: AssistantMessage; turnId: string | undefined } | undefined;

  for (const row of newestFirst) {
    const { item, turnId } = row;
    if (next && !continuesAssistantMessage(row, next)) {
      // A notice can interrupt a stream. Only a matching message ID can join chunks across it.
      if (
        item.type === "notification" &&
        next.item.messageId !== undefined &&
        (turnId === undefined || turnId === next.turnId)
      ) {
        continue;
      }
      break;
    }
    if (item.type === "assistant_message") {
      chunks.push(readText(row, item));
      next = { item, turnId };
    }
  }
  return chunks.length ? chunks.toReversed().join("") : null;
}

/** One message of a chat: an assistant reply with its chunks joined, or a user message. */
export interface ChatMessage {
  role: "assistant" | "user";
  text: string;
  /** When its first row was written. */
  timestamp: string;
}

/**
 * The replies and user messages of rows given oldest first. A reply's chunks join by the rule
 * `readLastAssistantMessage` reads them with; any other row ends the reply. `null` stands for a
 * row that is no message and no notice, so a store need not load it.
 */
export function readChatMessages<Row extends MessageRow & { timestamp: string }>(
  oldestFirst: Iterable<Row | null>,
  readText: (row: Row, item: AssistantMessage) => string = (_row, item) => item.text,
): ChatMessage[] {
  const messages: ChatMessage[] = [];
  let reply: { message: ChatMessage; last: Row; afterNotice: boolean } | null = null;
  for (const row of oldestFirst) {
    if (row === null) {
      reply = null;
      continue;
    }
    const { item } = row;
    if (item.type === "assistant_message") {
      // A notice can interrupt a stream. Only a matching message ID can join chunks across it.
      if (
        reply &&
        continuesAssistantMessage(reply.last, row) &&
        (!reply.afterNotice || item.messageId !== undefined)
      ) {
        reply.message.text += readText(row, item);
        reply.last = row;
        reply.afterNotice = false;
        continue;
      }
      const message: ChatMessage = {
        role: "assistant",
        text: readText(row, item),
        timestamp: row.timestamp,
      };
      messages.push(message);
      reply = { message, last: row, afterNotice: false };
      continue;
    }
    if (
      item.type === "notification" &&
      reply &&
      (row.turnId === undefined || row.turnId === reply.last.turnId)
    ) {
      reply.afterNotice = true;
      continue;
    }
    reply = null;
    if (item.type === "user_message") {
      messages.push({ role: "user", text: item.text, timestamp: row.timestamp });
    }
  }
  return messages;
}
