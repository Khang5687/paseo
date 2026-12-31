import type { StreamItem } from "@/types/stream";
import type { ChatOutlinePrompt } from "./model";

/** One row of "Your messages". */
export interface OutlineMessage {
  seq: number;
  /** Its place among every prompt of the chat, as on the desktop outline. Null until that is known. */
  number: number | null;
  text: string;
  /** Epoch milliseconds. */
  at: number;
  fromScript: boolean;
}

const PREVIEW_LENGTH = 120;
// The host cuts a preview at 120 characters, so an envelope can miss its end.
// The same two openings make a message a script's on the host (`SCRIPT_MESSAGE`, agent-manager.ts).
const SCRIPT_OPENING = /^\s*(?:\[agent-watchdog\]|<system-agent-home\b[^>]*>)\s*/;
const SCRIPT_CLOSING = /\s*<\/system-agent-home>\s*$/;
const SPOKEN_OPENING = /^\s*<(?:spoken_input|spoken-input)>/;
// A message of answers can hold the tag around its spoken lines only, further in.
const SPOKEN_ANSWERS = /^\s*(?:Q\d+ )?\([\s\S]*?<spoken_input>\s*(?:Q\d+ )?\(/;
const SPOKEN_INSTRUCTION = /(?<=<\/spoken[-_]input>)\s*<i[\s\S]*$/;
const SPOKEN_TAG = /<\/?spoken[-_]input>/g;

function readWords(raw: string, fromScript: boolean): string {
  if (fromScript) return raw.replace(SCRIPT_OPENING, "").replace(SCRIPT_CLOSING, "");
  if (!SPOKEN_OPENING.test(raw) && !SPOKEN_ANSWERS.test(raw)) return raw;
  return raw.replace(SPOKEN_INSTRUCTION, "").replace(SPOKEN_TAG, " ");
}

/** The words of a message, on one line, and whether a script sent them. */
export function readOutlineText(raw: string): { text: string; fromScript: boolean } {
  const fromScript = SCRIPT_OPENING.test(raw);
  // Enough of a long message for the preview, so a pasted file is not collapsed whole.
  const line = readWords(raw, fromScript)
    .slice(0, PREVIEW_LENGTH * 4)
    .replace(/\s+/g, " ")
    .trim();
  const text = line.length > PREVIEW_LENGTH ? `${line.slice(0, PREVIEW_LENGTH - 1)}…` : line;
  return { text, fromScript };
}

/** The prompts among the loaded rows, oldest first. A message the host has not placed yet is left out. */
export function readLoadedPrompts(
  items: readonly StreamItem[],
  epoch: string | null,
): ChatOutlinePrompt[] {
  const prompts: ChatOutlinePrompt[] = [];
  for (const item of items) {
    if (item.kind !== "user_message" || item.timelineCursor?.epoch !== epoch) continue;
    prompts.push({
      seq: item.timelineCursor.seq,
      timestamp: item.timestamp.toISOString(),
      preview: item.text,
    });
  }
  return prompts;
}

/**
 * Whether prompts can be missing between the host's index and these loaded ones. They must come
 * from rows without a hole, so an index that reaches into them needs no second ask when new
 * messages come.
 */
export function hasPromptGap(
  indexed: readonly ChatOutlinePrompt[],
  loaded: readonly ChatOutlinePrompt[],
): boolean {
  const oldest = loaded[0];
  return oldest !== undefined && (indexed.at(-1)?.seq ?? -1) < oldest.seq;
}

/**
 * Every message known now, oldest first: the host's index, and the loaded prompts it does not hold
 * yet. `complete` says that together they are the whole chat. Without that, only a message inside
 * the index has a number.
 */
export function listOutlineMessages(input: {
  indexed: readonly ChatOutlinePrompt[];
  loaded: readonly ChatOutlinePrompt[];
  complete: boolean;
}): OutlineMessage[] {
  const lastIndexed = input.indexed.at(-1)?.seq ?? -1;
  const bySeq = new Map<number, ChatOutlinePrompt>();
  for (const prompt of input.indexed) bySeq.set(prompt.seq, prompt);
  for (const prompt of input.loaded) bySeq.set(prompt.seq, prompt);
  return [...bySeq.values()]
    .sort((left, right) => left.seq - right.seq)
    .map((prompt, index) => {
      const { text, fromScript } = readOutlineText(prompt.preview);
      return {
        seq: prompt.seq,
        number: input.complete || prompt.seq <= lastIndexed ? index + 1 : null,
        text,
        at: Date.parse(prompt.timestamp),
        fromScript,
      };
    });
}

/** The scroll offset that puts a row in the middle of a list, or at its end when there is no more. */
export function resolveListOffset(input: {
  index: number;
  count: number;
  rowHeight: number;
  height: number;
}): number {
  const middle = (input.index + 0.5) * input.rowHeight - input.height / 2;
  const last = input.count * input.rowHeight - input.height;
  return Math.max(0, Math.min(last, middle));
}

/**
 * The message whose turn the reader is in: the last one at or before `seq`. Above the first one it
 * is the first. -1 when there is none.
 */
export function findCurrentMessage(
  messages: readonly { seq: number }[],
  seq: number | null,
): number {
  if (messages.length === 0) return -1;
  if (seq === null) return messages.length - 1;
  let low = 0;
  let high = messages.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (messages[middle].seq <= seq) low = middle;
    else high = middle - 1;
  }
  return low;
}
