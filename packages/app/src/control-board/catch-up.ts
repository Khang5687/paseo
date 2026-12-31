import type { TFunction } from "i18next";
import type { ChatListState } from "@/needs-you/model";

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

/** What the board says of a part that holds nothing. */
export type IdleKey =
  | "board.idle"
  | "board.readyNone"
  | "board.nothingElse"
  | "board.nothingRunning";

/** `none` only once every host sent its chats; null while a host that is away may hold some. */
export function idleWords(
  { whenEmpty }: ChatListState,
  none: IdleKey,
  t: TFunction,
): string | null {
  if (whenEmpty === "nothingWaits") return t(none);
  return whenEmpty === "loading" ? t("needsYou.loading") : null;
}

/** The parts as words, for the screen reader. */
export function catchUpWords(parts: readonly CatchUpPart[], t: TFunction): string {
  return parts.map((part) => catchUpPartWords(part, t)).join(" · ");
}
