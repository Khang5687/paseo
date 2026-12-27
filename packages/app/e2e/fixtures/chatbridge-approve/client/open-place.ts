import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";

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
/** Chats whose open card is on the screen, and how many times: a chat can stand in two panes. */
const shown = new Map<string, number>();
/** The card that stood open last in each chat. */
const lastOpen = new Map<string, string>();
/** What asks for the place in each chat. A card that he folded away must not ask again when the chat is drawn anew. */
const asked = new Map<string, ReadonlySet<string>>();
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

/** The pills count the open card too while it is not on the screen: another plugin's card is there, or it crashed. */
export function useIsShown(chat: string): boolean {
  const read = () => shown.has(chat);
  return useSyncExternalStore(subscribe, read, read);
}

function countShown(chat: string, step: 1 | -1): void {
  const count = (shown.get(chat) ?? 0) + step;
  if (count > 0) shown.set(chat, count);
  else shown.delete(chat);
  for (const listener of listeners) listener();
}

export interface Candidate {
  /** Tells the times apart that one card asks for him. */
  key: string;
  id: string;
  /** Shows only when he opened it. */
  quiet: boolean;
  /** False when he opened it, true when he folded it or opened another. */
  folded: boolean | undefined;
  /** He has a text box open in it. */
  typed: boolean;
}

/**
 * Which card of a chat stands open: the one he opened, else the one he types in, else the one that stood there last,
 * else the oldest. An older card that starts to ask must not take the place of the one he reads.
 */
export function chooseOpen(cards: readonly Candidate[], last: string | undefined): Candidate | null {
  const turns = cards.filter(({ quiet, folded }) => !quiet && folded === undefined);
  return cards.find(({ folded }) => folded === false) ?? turns.find(({ typed }) => typed) ?? turns.find(({ id }) => id === last) ?? turns[0] ?? null;
}

export const lastOpenIn = (chat: string): string | undefined => lastOpen.get(chat);

/** A list that just opened has no cards yet (not `ready`), and must not forget what the card and the pills know. */
export function useKeepOpen(chat: string, ready: boolean, id: string | undefined): void {
  useLayoutEffect(() => {
    if (!ready) return;
    if (id === undefined) lastOpen.delete(chat);
    else lastOpen.set(chat, id);
  }, [chat, ready, id]);
}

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
    const before = asked.get(chat);
    asked.set(chat, new Set(needs));
    if (!hasCard) return close?.();
    if (needs.some((need) => !before?.has(need))) wantsOpen?.(false);
    wantsOpen?.(true);
  }, [chat, ready, hasCard, allNeeds, wantsOpen, close]);
  const isShown = hasCard && !isCovered;
  // Before the pills are on the screen. The clean-up runs for a card that crashed too.
  useLayoutEffect(() => {
    if (!isShown) return;
    countShown(chat, 1);
    return () => countShown(chat, -1);
  }, [chat, isShown]);
  useEffect(() => {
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
