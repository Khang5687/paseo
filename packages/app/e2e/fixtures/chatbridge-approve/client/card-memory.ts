import { useCallback, useSyncExternalStore } from "react";

/** One message he is typing in. */
export interface Draft {
  index: number;
  text: string;
}

/** What he changed but did not send yet, by message: his own text, or null for one he removed. */
export type Changes = ReadonlyMap<number, string | null>;
const NO_CHANGES: Changes = new Map();

/** What the owner did to one card on this device. */
interface CardMemory {
  /** Unset until he folds it, or opens this one or another. */
  folded?: boolean;
  draft?: Draft;
  changes?: Changes;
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
export function useDraft(id: string): Draft | undefined {
  const read = useCallback(() => memory.get(id)?.draft, [id]);
  return useSyncExternalStore(subscribe, read, read);
}

export function useChanges(id: string): Changes {
  const read = useCallback(() => memory.get(id)?.changes ?? NO_CHANGES, [id]);
  return useSyncExternalStore(subscribe, read, read);
}

export const setDraft = (id: string, draft: Draft | undefined): void => change(id, { draft });

/** `text` undefined takes his change back. */
export function setChange(id: string, index: number, text: string | null | undefined): void {
  const changes = new Map(memory.get(id)?.changes);
  if (text === undefined) changes.delete(index);
  else changes.set(index, text);
  change(id, { changes });
}

/** His changes are on the host now. */
export const forgetEdits = (id: string): void => change(id, { draft: undefined, changes: undefined });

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
