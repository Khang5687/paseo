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

export const isTyping = (key: string): boolean => memory.get(key)?.typing !== undefined;

export function remember(key: string, next: PostMemory): void {
  memory.set(key, { ...memory.get(key), ...next });
  for (const listener of listeners) listener();
}

export function forget(...keys: string[]): void {
  for (const key of keys) memory.delete(key);
  for (const listener of listeners) listener();
}

/** Which of a chat's cards shows in full: the one he opened, else the oldest that needs him and he never folded. */
export function useOpenPost(ids: readonly string[], needHim: readonly string[]) {
  const read = () =>
    ids.find((id) => memory.get(id)?.folded === false) ??
    needHim.find((id) => memory.get(id)?.folded === undefined) ??
    null;
  const openId = useSyncExternalStore(subscribe, read, read);
  return {
    openId,
    /** He opened it, as opposed to one that opens by itself. */
    opened: openId !== null && memory.get(openId)?.folded === false,
    // Folding one folds all: another card must not jump into its place.
    show: (chosen: string | null) => ids.forEach((id) => remember(id, { folded: id !== chosen })),
  };
}
