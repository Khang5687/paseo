import type { StreamItem } from "@/types/stream";

/** What the agent's reply says about one numbered mark. */
export type PinStatus = "done" | "needs-you";

// "needs you" is matched first: "not done" and "couldn't fix" contain a done word.
const NEEDS_YOU = String.raw`needs?\s+(?:you|your)\b|question\b|asks?\s+you\b|blocked\b|not\s+(?:done|fixed)\b|(?:can't|cannot|couldn't|could\s+not)\b`;
const DONE = String.raw`done\b|fixed\b|finished\b|complete[d]?\b|resolved\b|changed\b|updated\b|removed\b`;
// Ticks and the question mark emoji, which read the same on either side of a number.
const MARK = String.raw`✅|✓|✔️?|☑️?|❓`;
// Spaces within one line: a number never takes a status from the next line.
const SP = String.raw`[ \t]`;
// A number, or a run like "1, 2 and 4", optionally after "pin" or "#".
const NUMBERS = String.raw`(?:pins?${SP}*)?#?\d{1,3}(?:${SP}*(?:,|and|&|\+)${SP}*#?\d{1,3})*`;
// The number, then a separator and an optional verb, then the status word.
const NUMBER_FIRST = new RegExp(
  String.raw`(?:^|[^\w#])(${NUMBERS})${SP}*(?:[:.)\-–—]${SP}*)?(?:(?:is|are|was|were|now|all|both)${SP}+)*(?:(${NEEDS_YOU})|(${DONE}))`,
  "giu",
);
// A mark before the number: "✅ 1 ✅ 2 ❓ 3".
const MARK_FIRST = new RegExp(String.raw`(${MARK})${SP}*(?:pin${SP}*)?#?(\d{1,3})\b`, "giu");
// A mark after the number: "1 ✅, 2 ✅, 3 ❓". Read only when no mark comes first, since
// "✅ 1 ✅ 2" also has a mark after 1.
const MARK_AFTER = new RegExp(
  String.raw`(?:^|[^\w#])(?:pin${SP}*)?#?(\d{1,3})${SP}*[:.)]?${SP}*(${MARK})`,
  "giu",
);
// A heading word, then the numbers: "Done: 1, 2" or "Needs you - 3".
const STATUS_FIRST = new RegExp(
  String.raw`(?:^|[^\w])(?:(needs${SP}+you|questions?)|(done|fixed))${SP}*[:\-–—]${SP}*(${NUMBERS})`,
  "giu",
);

function numbersIn(run: string): number[] {
  return Array.from(run.matchAll(/\d{1,3}/g), (match) => Number(match[0]));
}

/**
 * Reads an agent's reply for "1 done", "2: fixed", "3 needs you" and close variants. Only the
 * numbers the photo has count; a number mentioned twice takes its last status.
 */
export function parsePinStatuses(
  reply: string,
  numbers: readonly number[],
): Map<number, PinStatus> {
  const wanted = new Set(numbers);
  const found: { at: number; number: number; status: PinStatus }[] = [];
  for (const match of reply.matchAll(NUMBER_FIRST)) {
    const status: PinStatus = match[2] ? "needs-you" : "done";
    for (const number of numbersIn(match[1])) {
      if (wanted.has(number)) found.push({ at: match.index, number, status });
    }
  }
  for (const match of reply.matchAll(STATUS_FIRST)) {
    const status: PinStatus = match[1] ? "needs-you" : "done";
    for (const number of numbersIn(match[3])) {
      if (wanted.has(number)) found.push({ at: match.index, number, status });
    }
  }
  const markFirst = Array.from(reply.matchAll(MARK_FIRST), (match) => ({
    at: match.index,
    number: Number(match[2]),
    mark: match[1],
  }));
  const marks =
    markFirst.length > 0
      ? markFirst
      : Array.from(reply.matchAll(MARK_AFTER), (match) => ({
          at: match.index,
          number: Number(match[1]),
          mark: match[2],
        }));
  for (const { at, number, mark } of marks) {
    if (wanted.has(number))
      found.push({ at, number, status: mark === "❓" ? "needs-you" : "done" });
  }
  found.sort((a, b) => a.at - b.at);
  const statuses = new Map<number, PinStatus>();
  for (const { number, status } of found) statuses.set(number, status);
  return statuses;
}

/**
 * The agent's words after one of your messages: every assistant message up to your next one.
 * `items` is the loaded timeline, oldest first. Empty when nothing came yet.
 */
export function replyAfterItem(items: readonly StreamItem[], itemId: string): string {
  const start = items.findIndex((item) => item.id === itemId);
  if (start < 0) return "";
  const parts: string[] = [];
  for (const item of items.slice(start + 1)) {
    if (item.kind === "user_message") break;
    if (item.kind === "assistant_message") parts.push(item.text);
  }
  return parts.join("\n");
}
