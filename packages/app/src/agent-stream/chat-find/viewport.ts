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

function countLines(text: string): number {
  return text
    .split("\n")
    .reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / LINE_LETTERS)), 0);
}

/**
 * About how far down its message the first match is, 0 to 1. Native text does not say where its
 * lines are, so they are counted from the source; code, tables and pictures make it less exact.
 */
export function matchDepth(text: string, terms: ChatFindTerms): number {
  const pattern = findPattern(terms.text, terms);
  const at = pattern ? text.search(pattern) : -1;
  return at < 0 ? 0 : (countLines(text.slice(0, at)) - 0.5) / countLines(text);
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
