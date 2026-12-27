import { useEffect, useSyncExternalStore } from "react";

/** The app's one place for an open card above a message box. An older app has none, and shows each plugin's card. */
export interface OpenPlace {
  isOpen?: boolean;
  open?(): void;
  wantsOpen?(wants: boolean): void;
  close?(): void;
  fold?(): void;
}

/** Chats where he picked a card in the list, and the card did not take the place yet. */
const picked = new Set<string>();
/** Chats whose open card he picked himself. */
const byHim = new Set<string>();
/** Chats where another plugin's card has the place. */
const covered = new Set<string>();
/** What asked for the place before. A card that he folded away must not ask again when the chat is drawn anew. */
const asked = new Set<string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function mark(chats: Set<string>, chat: string, on: boolean): void {
  if (chats.has(chat) === on) return;
  if (on) chats.add(chat);
  else chats.delete(chat);
  for (const listener of listeners) listener();
}

function useMark(chats: Set<string>, chat: string): boolean {
  const read = () => chats.has(chat);
  return useSyncExternalStore(subscribe, read, read);
}

/** For the list behind the pill, which has no hand on the place itself. */
export const takePlace = (chat: string): void => mark(picked, chat, true);

/** The pill counts the open card too while another plugin's card stands in its place. */
export const useIsCovered = (chat: string): boolean => useMark(covered, chat);

export interface Wanted {
  /** The host told which cards there are. Until then an empty list says nothing. */
  ready: boolean;
  hasCard: boolean;
  /** Each card that needs him, and why. A new one asks anew, though he folded the place empty before. */
  needs: readonly string[];
}

/** Asks for the place while there is a card to show, and says whether this plugin has it, and by his own pick. */
export function useOpenPlace(chat: string, place: OpenPlace, { ready, hasCard, needs }: Wanted): { isMine: boolean; isPicked: boolean } {
  const { isOpen = false, open, wantsOpen, close } = place;
  const isWaiting = useMark(picked, chat);
  const isPicked = useMark(byHim, chat);
  const isCovered = wantsOpen !== undefined && hasCard && !isOpen;
  const allNeeds = needs.join("\n");
  useEffect(() => {
    if (!ready) return;
    if (!hasCard) return close?.();
    const isNew = needs.filter((need) => !asked.has(need));
    for (const need of isNew) asked.add(need);
    if (isNew.length > 0) wantsOpen?.(false);
    wantsOpen?.(true);
  }, [ready, hasCard, allNeeds, wantsOpen, close]);
  useEffect(() => {
    mark(covered, chat, isCovered);
    // It may come back by itself, and then he did not reach for it.
    if (isCovered || !hasCard) mark(byHim, chat, false);
  }, [chat, isCovered, hasCard]);
  useEffect(() => {
    if (!isWaiting) return;
    mark(picked, chat, false);
    mark(byHim, chat, true);
    open?.();
  }, [isWaiting, chat, open]);
  // The card is drawn before the effect above runs.
  return { isMine: !isCovered, isPicked: isPicked || isWaiting };
}
