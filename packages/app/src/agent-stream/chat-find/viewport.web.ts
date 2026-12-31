import { createHighlightMark } from "@/styles/highlight-marks.web";
import type { ChatFindOperations } from "./model";
import type { ChatFindProps } from "./types";
import { findMessageMatches, findMessageRows, findRenderedMatches } from "./ranges.web";

interface ViewportInput {
  getBindings(): Pick<ChatFindProps, "viewportRef" | "revealLoadedMessage" | "visibleMessageIds">;
  getRoot(): HTMLElement | null;
  highlightName: string;
}

function rowOf(range: Range): HTMLElement | null {
  return range.startContainer.parentElement?.closest<HTMLElement>("[data-history-row-id]") ?? null;
}

export function createFindViewport({
  getBindings,
  getRoot,
  highlightName,
}: ViewportInput): Pick<ChatFindOperations, "reveal" | "clear"> {
  const mark = createHighlightMark(highlightName);
  return {
    clear: mark.clear,
    // The source message owns navigation; the rendered occurrence owns its position.
    reveal(messageId, terms, occurrence, signal) {
      return new Promise((resolve, reject) => {
        let frame = 0;
        let started = false;
        const deadline = performance.now() + 5000;
        const cleanup = () => {
          cancelAnimationFrame(frame);
          signal.removeEventListener("abort", cancelled);
        };
        const cancelled = () => {
          cleanup();
          reject(new Error("Search cancelled"));
        };
        const poll = () => {
          if (signal.aborted) {
            cancelled();
            return;
          }
          if (performance.now() >= deadline) {
            cleanup();
            reject(new Error("Could not reveal this match; retry"));
            return;
          }
          const current = getBindings();
          if (!current.visibleMessageIds.has(messageId)) {
            current.revealLoadedMessage(messageId);
            frame = requestAnimationFrame(poll);
            return;
          }
          if (!started) {
            current.viewportRef.current?.scrollToMessage?.(messageId);
            started = true;
          }
          const rows = findMessageRows(getRoot(), messageId);
          if (!rows.some((row) => row.getBoundingClientRect().height)) {
            frame = requestAnimationFrame(poll);
            return;
          }
          if (rows.some((row) => row.querySelector('[aria-busy="true"]'))) {
            frame = requestAnimationFrame(poll);
            return;
          }
          const ranges = findMessageMatches(getRoot(), messageId, terms.text, terms);
          const index =
            occurrence < 0 ? ranges.length - 1 : Math.min(occurrence, ranges.length - 1);
          const range = ranges[index];
          cleanup();
          if (!range) {
            resolve({ occurrence: 0, count: 0 });
            return;
          }
          // The settle loop re-resolves the range every frame because scrolling
          // invalidates it. Re-counting the whole message would let a row mounting or
          // unmounting mid-scroll shift which occurrence a fixed index names, so the
          // occurrence is pinned to its own row for the rest of this reveal.
          const row = rowOf(range);
          const indexInRow = ranges
            .slice(0, index)
            .filter((earlier) => rowOf(earlier) === row).length;
          current.viewportRef.current?.scrollToMessage?.(messageId, {
            signal,
            targetTop() {
              const selected = row
                ? findRenderedMatches(row, terms.text, terms)[indexInRow]
                : undefined;
              if (!selected) return null;
              mark.set([selected]);
              const widget = getRoot()?.querySelector<HTMLElement>(
                '[data-chat-find-widget="true"]',
              );
              const clearance = widget ? widget.getBoundingClientRect().height + 8 : 0;
              return selected.getBoundingClientRect().top - clearance;
            },
          });
          mark.set([range]);
          resolve({ occurrence: index, count: ranges.length });
        };
        signal.addEventListener("abort", cancelled, { once: true });
        // Rows that are not mounted yet are drawn by the first frame, not asked for in it.
        const { visibleMessageIds, revealLoadedMessage } = getBindings();
        if (!visibleMessageIds.has(messageId)) revealLoadedMessage(messageId);
        frame = requestAnimationFrame(poll);
      });
    },
  };
}
