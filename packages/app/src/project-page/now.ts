import { replyNow } from "@getpaseo/protocol/reply-sections";

/** "Now" on the project page: the Goal and Left to do lines of the manager's last reply (q545). */
export interface ManagerNow {
  goal: string | null;
  left: ManagerNowItem[];
  /** When the manager wrote that reply. */
  at: Date;
}

/** One Left to do line; `key` tells apart two lines with the same words. */
export interface ManagerNowItem {
  key: string;
  text: string;
}

function keyItems(texts: readonly string[]): ManagerNowItem[] {
  const seen: Record<string, number> = {};
  return texts.map((text) => {
    const count = (seen[text] ?? 0) + 1;
    seen[text] = count;
    return { key: `${text}#${count}`, text };
  });
}

interface TimelineEntryInput {
  item: { type: string; text?: string };
  timestamp: string;
}

/**
 * The newest assistant message in the page of timeline entries (oldest first) that has a Goal line
 * or a Left to do section. Replies without them, such as a one-line answer to another agent, are
 * skipped so the page keeps the last real status. No model call.
 */
export function latestReplyNow(entries: readonly TimelineEntryInput[]): ManagerNow | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.item.type !== "assistant_message" || !entry.item.text) continue;
    const now = replyNow(entry.item.text);
    if (now) return { goal: now.goal, left: keyItems(now.left), at: new Date(entry.timestamp) };
  }
  return null;
}
