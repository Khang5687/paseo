import type { OutboxEntry } from "./model";

/** What the message box holds now. */
export type BoxContent = "nothing" | "command" | "words";

/** `/compact`, `/plugin:name words`, and one he starts to type; not a path like `/home/me`. */
const COMMAND = /^\s*\/(?:$|[^\s/"']+(?:\s|$))/;

export function readBoxContent(text: string, hasAttachments: boolean): BoxContent {
  if (COMMAND.test(text)) return "command";
  return text.trim() === "" && !hasAttachments ? "nothing" : "words";
}

/**
 * Which of the messages on their way back (oldest first) go in the box now, and the first one that
 * stays on the list. Words join what the box holds. A command only works as a message of its own,
 * so it waits for an empty box, and those after it wait behind it. Answers have their cards, so
 * they never wait.
 */
export function splitReturned(
  returned: readonly OutboxEntry[],
  box: BoxContent,
): { ready: OutboxEntry[]; held: OutboxEntry | null } {
  const ready = returned.filter((entry) => entry.questionIds);
  let content = box;
  for (const entry of returned) {
    if (entry.questionIds) continue;
    const isCommand = COMMAND.test(entry.text);
    if (content === "command" || (isCommand && content !== "nothing")) {
      return { ready, held: entry };
    }
    ready.push(entry);
    content = isCommand ? "command" : "words";
  }
  return { ready, held: null };
}
