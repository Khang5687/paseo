import { useCallback, useLayoutEffect, useState } from "react";

/** How long after a row left a press may still aim at the row that was there. */
export const QUEUE_SETTLE_MS = 600;

/**
 * When a row leaves, the rows around it slide under the finger. The second tap of a double tap
 * then lands on a message, or a button, he did not choose.
 */
export class QueueTapGuard {
  private rowIds: readonly string[] = [];
  private leftAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly now: () => number = Date.now) {}

  rowsShown(rowIds: readonly string[]): void {
    const shown = new Set(rowIds);
    const hasLeft = this.rowIds.some((id) => !shown.has(id));
    // With the last row gone nothing slides, so a message queued right after it is his own.
    if (rowIds.length === 0) this.leftAt = Number.NEGATIVE_INFINITY;
    else if (hasLeft) this.leftAt = this.now();
    this.rowIds = rowIds;
  }

  allowsPress(): boolean {
    return this.now() - this.leftAt >= QUEUE_SETTLE_MS;
  }
}

/** Says whether a press on the queue may act, given every row it holds, folded ones too. */
export function useQueueTapGuard(rows: ReadonlyArray<{ id: string }>): () => boolean {
  const [guard] = useState(() => new QueueTapGuard());
  useLayoutEffect(() => guard.rowsShown(rows.map((row) => row.id)), [guard, rows]);
  return useCallback(() => guard.allowsPress(), [guard]);
}
