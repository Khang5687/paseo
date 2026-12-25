import type { ChatFindOperations } from "./model";
import type { ChatFindProps } from "./types";

type Bindings = Pick<ChatFindProps, "viewportRef" | "revealLoadedMessage" | "visibleMessageIds">;

/** A folded turn mounts its rows a frame or more after it opens. */
const REVEAL_DEADLINE_MS = 5000;

/**
 * Native reveal: open the message's folded turn if needed, wait for its row to mount, then scroll
 * it to the top. Native text has no ranges to count, so the message is one match; its words are
 * marked by the message itself (`ChatFindMark`).
 */
export function createNativeFindViewport(
  getBindings: () => Bindings,
): Pick<ChatFindOperations, "reveal" | "clear" | "oneStopPerMessage"> {
  return {
    oneStopPerMessage: true,
    clear() {},
    reveal(messageId, _terms, _occurrence, signal) {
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
          current.viewportRef.current?.scrollToMessage?.(messageId);
          resolve({ occurrence: 0, count: 1 });
        };
        signal.addEventListener("abort", cancelled);
        if (signal.aborted) cancelled();
        else poll();
      });
    },
  };
}
