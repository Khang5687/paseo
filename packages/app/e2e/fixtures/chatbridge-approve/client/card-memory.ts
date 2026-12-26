import { useCallback, useSyncExternalStore } from "react";

/** What the owner did to one card on this device. */
interface CardMemory {
  /** Unset until he folds it, or opens this one or another. */
  folded?: boolean;
  /** His text while he edits. */
  draft?: string;
}

const memory = new Map<string, CardMemory>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function change(id: string, next: CardMemory): void {
  memory.set(id, { ...memory.get(id), ...next });
  for (const listener of listeners) listener();
}

/**
 * Kept outside the component: the card unmounts when he looks at another chat or at a file, and his
 * half-written text must still be there when he comes back.
 */
export function useDraft(id: string): [string | undefined, (draft: string | undefined) => void] {
  const read = useCallback(() => memory.get(id)?.draft, [id]);
  const write = useCallback((draft: string | undefined) => change(id, { draft }), [id]);
  return [useSyncExternalStore(subscribe, read, read), write];
}

/** Which one of a chat's open cards shows in full: the one he opened, else the oldest he never folded. */
export function useOpenCard(ids: readonly string[]): { openId: string | null; open(id: string | null): void } {
  const read = () =>
    ids.find((id) => memory.get(id)?.folded === false) ?? ids.find((id) => memory.get(id)?.folded === undefined) ?? null;
  return {
    openId: useSyncExternalStore(subscribe, read, read),
    // Folding one folds all: another card must not jump into its place.
    open: (chosen) => ids.forEach((id) => change(id, { folded: id !== chosen })),
  };
}
