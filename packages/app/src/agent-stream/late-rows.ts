import { type RefObject, useDeferredValue, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { getStreamItemMessageId, type StreamItem } from "@/types/stream";
import type { RevealedHistory } from "./use-stream-history-window";

const NONE: ReadonlyMap<string, number> = new Map();

/**
 * Drawing every row of a jump far up the chat takes several times as long as drawing the screen it
 * lands on. The rows from one screen below the revealed message on, up to the rows that were there
 * before, are drawn after it. Each holds this height until then.
 */
export function findLateRows(input: {
  rows: StreamItem[];
  revealed: RevealedHistory | null | undefined;
  viewportHeight: number;
  estimateHeight(item: StreamItem): number;
}): ReadonlyMap<string, number> {
  const { rows, revealed, viewportHeight, estimateHeight } = input;
  if (!revealed) return NONE;
  const end = rows.findIndex((row) => row.id === revealed.endId);
  const target = rows.findLastIndex((row) => getStreamItemMessageId(row) === revealed.messageId);
  if (target < 0 || target >= end) return NONE;
  const late = new Map<string, number>();
  let below = 0;
  for (const row of rows.slice(target + 1, end)) {
    const height = estimateHeight(row);
    if (below >= viewportHeight) late.set(row.id, height);
    below += height;
  }
  return late;
}

interface WaitingRow {
  placeholderRef: RefObject<HTMLDivElement | null>;
  draw(): void;
}
const waitingRows = new Set<WaitingRow>();

/**
 * Run after every scroll, in its frame: the scroll event of a scroll set here comes a frame later.
 * Rows lower than guessed bring the next ones on screen, so it goes on until none is left there.
 */
export function drawLateRowsOnScreen(): void {
  for (;;) {
    const reached = [...waitingRows].filter(({ placeholderRef }) => {
      const box = placeholderRef.current?.getBoundingClientRect();
      return box && box.bottom > 0 && box.top < window.innerHeight;
    });
    if (reached.length === 0) return;
    for (const row of reached) waitingRows.delete(row);
    flushSync(() => reached.forEach((row) => row.draw()));
  }
}

/** A row that mounts with a height holds it until it is drawn: in the background, or on screen. */
export function useLateDraw(lateHeight: number | undefined) {
  const [height] = useState(lateHeight);
  const placeholderRef = useRef<HTMLDivElement>(null);
  // Any first value, also the same one, makes React draw the row a second time.
  const isDue = useDeferredValue(true, height === undefined ? undefined : false);
  const [isReached, setIsReached] = useState(false);
  const isDrawn = isDue || isReached;
  useLayoutEffect(() => {
    if (isDrawn) return;
    const row = { placeholderRef, draw: () => setIsReached(true) };
    waitingRows.add(row);
    return () => void waitingRows.delete(row);
  }, [isDrawn]);
  return { isDrawn, height, placeholderRef };
}
