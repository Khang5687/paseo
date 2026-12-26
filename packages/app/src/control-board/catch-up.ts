import type { TFunction } from "i18next";

// The catch-up line (docs/control-board.md): "6 waiting · 4 finished · 1 failed", where the
// owner's eye lands first, each number a key to its list. A part at zero is left out.

export type CatchUpKind = "waiting" | "finished" | "failed";

export interface CatchUpPart {
  kind: CatchUpKind;
  count: number;
}

export interface CatchUpCounts {
  waiting: number;
  finished: number;
  failed: number;
}

const ORDER: readonly CatchUpKind[] = ["waiting", "finished", "failed"];

export function catchUpParts(counts: CatchUpCounts): CatchUpPart[] {
  return ORDER.flatMap((kind) => (counts[kind] > 0 ? [{ kind, count: counts[kind] }] : []));
}

export function catchUpPartWords(part: CatchUpPart, t: TFunction): string {
  if (part.kind === "waiting") return t("board.catchUpWaiting", { count: part.count });
  if (part.kind === "finished") return t("board.catchUpFinished", { count: part.count });
  return t("board.catchUpFailed", { count: part.count });
}

/** The whole line as words: the screen reader's label, and "Nothing needs you" when all is zero. */
export function catchUpWords(counts: CatchUpCounts, t: TFunction): string {
  const parts = catchUpParts(counts);
  if (parts.length === 0) return t("board.idle");
  return parts.map((part) => catchUpPartWords(part, t)).join(" · ");
}
