import { findPattern } from "@getpaseo/protocol/search/find-text";
import { isMessageItem } from "./loaded-text";
import type { ChatFindOperations } from "./model";
import type { ChatFindProps, ChatFindTerms } from "./types";

type Bindings = Pick<
  ChatFindProps,
  "items" | "viewportRef" | "revealLoadedMessage" | "visibleMessageIds"
>;

/** A folded turn mounts its rows a frame or more after it opens. */
const REVEAL_DEADLINE_MS = 5000;

/** Letters on one line of a phone. */
const LINE_LETTERS = 45;
/** Heights in lines of text, from `components/markdown/styles.ts` on a phone. */
const BLOCK_GAP = 0.55;
const CODE_PADDING = 0.55;
const TABLE_ROW = 1.75;
const HEADING_LINE = 1.2;
const LIST_ITEM_GAP = 0.2;

function countLines(text: string): number {
  let lines = 0;
  let inCode = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("```")) {
      inCode = !inCode;
      lines += CODE_PADDING;
    } else if (inCode) {
      lines += 1;
    } else if (!line.trim()) {
      lines += BLOCK_GAP;
    } else if (line.startsWith("|")) {
      // The rule under a table's head draws no row.
      if (!/^\|[-:| ]+$/.test(line)) lines += TABLE_ROW;
    } else {
      const shown = line.replace(/\]\([^)]*\)|\*\*|`/g, "");
      const wrapped = Math.ceil(shown.length / LINE_LETTERS);
      lines += /^#{1,6} /.test(line) ? wrapped * HEADING_LINE : wrapped;
      if (/^\s*([-*+]|\d+[.)]) /.test(line)) lines += LIST_ITEM_GAP;
    }
  }
  return lines;
}

/**
 * About how far down its message the first match is, 0 to 1. Native text does not say where its
 * lines are, so they are counted from the source; pictures and formulas make it less exact.
 */
export function matchDepth(text: string, terms: ChatFindTerms): number {
  const pattern = findPattern(terms.text, terms);
  const at = pattern ? text.search(pattern) : -1;
  if (at < 0) return 0;
  // A link cut in half by the match counts its address, which the whole text leaves out.
  const above = Math.max(0, countLines(text.slice(0, at)) - 0.5);
  return Math.min(1, above / Math.max(1, countLines(text)));
}

/**
 * Native reveal: open the message's folded turn if needed, wait for its row to mount, then scroll
 * to it. Native text has no ranges to count, so the message is one match; its words are marked by
 * the message itself (`ChatFindMark`).
 */
export function createNativeFindViewport(
  getBindings: () => Bindings,
): Pick<ChatFindOperations, "reveal" | "clear" | "oneStopPerMessage"> {
  return {
    oneStopPerMessage: true,
    clear() {
      getBindings().viewportRef.current?.showMatch?.(null);
    },
    reveal(messageId, terms, _occurrence, signal) {
      return new Promise((resolve, reject) => {
        let frame = 0;
        const deadline = Date.now() + REVEAL_DEADLINE_MS;
        const cleanup = () => {
          cancelAnimationFrame(frame);
          signal.removeEventListener("abort", cancelled);
        };
        const cancelled = () => {
          cleanup();
          reject(new Error("Search cancelled"));
        };
        const poll = () => {
          const current = getBindings();
          if (!current.visibleMessageIds.has(messageId)) {
            if (Date.now() >= deadline) {
              cleanup();
              reject(new Error("Could not reveal this match; retry"));
              return;
            }
            current.revealLoadedMessage(messageId);
            frame = requestAnimationFrame(poll);
            return;
          }
          cleanup();
          const message = current.items.find((item) => item.id === messageId);
          current.viewportRef.current?.showMatch?.({
            messageId,
            depth: message && isMessageItem(message) ? matchDepth(message.text, terms) : 0,
          });
          resolve({ occurrence: 0, count: 1 });
        };
        signal.addEventListener("abort", cancelled);
        if (signal.aborted) cancelled();
        else poll();
      });
    },
  };
}
