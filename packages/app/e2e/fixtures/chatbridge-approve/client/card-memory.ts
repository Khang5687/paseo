import { useCallback, useSyncExternalStore } from "react";

/** What the owner did to one card on this device. */
export interface CardMemory {
  /** Unset until he folds or opens it. */
  folded?: boolean;
  /** His text while he edits. */
  draft?: string;
}

const EMPTY: CardMemory = {};
const memory = new Map<string, CardMemory>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Kept outside the component: the card unmounts when he looks at another chat or at a file, and his
 * half-written text must still be there when he comes back.
 */
export function useCardMemory(id: string): [CardMemory, (change: CardMemory) => void] {
  const read = useCallback(() => memory.get(id) ?? EMPTY, [id]);
  const change = useCallback(
    (next: CardMemory) => {
      memory.set(id, { ...memory.get(id), ...next });
      for (const listener of listeners) listener();
    },
    [id],
  );
  return [useSyncExternalStore(subscribe, read, read), change];
}
