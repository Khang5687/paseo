import { useCallback, useSyncExternalStore } from "react";
import type { PostCard } from "../shared/post";

/** What the owner did to one card on this device. */
interface PostMemory {
  /** Unset until he folds it, or opens this one or another. */
  folded?: boolean;
  /** The text box that is open: his own words for the post, or what he wants to be different. */
  typing?: { what: "text" | "wish"; text: string };
  /** His own text, not sent yet. */
  edit?: string;
  /** The last copy did not reach the clipboard. */
  copyFailed?: boolean;
}

const NOTHING: PostMemory = {};
const memory = new Map<string, PostMemory>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Names a version, so an edit never lands on another text. */
export const editKey = (card: PostCard): string => `${card.id}-${card.version}`;

/**
 * Kept outside the component: the card unmounts when he looks at another chat or at a file, and his half-written
 * text must still be there when he comes back.
 */
export function usePostMemory(key: string): PostMemory {
  const read = useCallback(() => memory.get(key) ?? NOTHING, [key]);
  return useSyncExternalStore(subscribe, read, read);
}

/** The newest version before this one that has words of his, and those words. */
export function useOlderWords({ id, version }: PostCard): { words: string; drop(): void } | null {
  const read = () => {
    for (let older = version - 1; older > 0; older -= 1) {
      const kept = memory.get(`${id}-${older}`);
      const words = kept?.typing?.text.trim() || kept?.edit;
      if (words) return words;
    }
    return null;
  };
  const words = useSyncExternalStore(subscribe, read, read);
  if (words === null) return null;
  // Still older ones were offered on the version after them.
  return { words, drop: () => forget(...Array.from({ length: version - 1 }, (_, older) => `${id}-${older + 1}`)) };
}

export const isTyping = (key: string): boolean => memory.get(key)?.typing !== undefined;

export function remember(key: string, next: PostMemory): void {
  memory.set(key, { ...memory.get(key), ...next });
  for (const listener of listeners) listener();
}

export function forget(...keys: string[]): void {
  for (const key of keys) memory.delete(key);
  for (const listener of listeners) listener();
}

/**
 * Which of a chat's cards shows in full: the one he opened, else the one he types in, else the oldest he never folded.
 * A `quiet` one shows only when he opened it. `key` tells the times apart that one card asks for him.
 */
export function useOpenPost(cards: readonly { key: string; typingKey: string; quiet: boolean }[]) {
  const folded = (key: string) => memory.get(key)?.folded;
  const read = () => {
    const turns = cards.filter(({ key, quiet }) => !quiet && folded(key) === undefined);
    const chosen = cards.find(({ key }) => folded(key) === false) ?? turns.find(({ typingKey }) => isTyping(typingKey)) ?? turns[0];
    return chosen?.key ?? null;
  };
  const openKey = useSyncExternalStore(subscribe, read, read);
  // Read on its own: his tap on the row of the card whose turn it is changes only this.
  const isOpened = () => openKey !== null && folded(openKey) === false;
  return {
    openKey,
    /** He opened it, as opposed to one that opens by itself. */
    opened: useSyncExternalStore(subscribe, isOpened, isOpened),
    // Folding one folds all: another card must not jump into its place.
    show: (chosen: string | null) => cards.forEach(({ key }) => remember(key, { folded: key !== chosen })),
  };
}
