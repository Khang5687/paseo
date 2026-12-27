import type { PluginComposerCardPlace } from "@getpaseo/plugin/client";
import { create } from "zustand";

/** The one place for an open card above a chat's message box. */
interface Place {
  open: string | null;
  /** Cards that asked to be open, the first one first. */
  asked: readonly string[];
}

const FREE: Place = { open: null, asked: [] };

/** By chat. Outlives the chat's tab, so he finds the card open that he left open. */
const usePlaces = create<Record<string, Place>>(() => ({}));

function change(chat: string, next: (place: Place) => Place): void {
  usePlaces.setState((places) => {
    const place = places[chat] ?? FREE;
    const changed = next(place);
    return changed === place ? places : { ...places, [chat]: changed };
  });
}

export function useIsCardOpen(chat: string, card: string): boolean {
  return usePlaces((places) => places[chat]?.open === card);
}

export function cardPlace(chat: string, card: string): Omit<PluginComposerCardPlace, "isOpen"> {
  return {
    open: () => change(chat, (place) => (place.open === card ? place : { ...place, open: card })),
    wantsOpen: (wants) =>
      change(chat, (place) => {
        if (wants === place.asked.includes(card)) return place;
        // An open card stays until it closes itself: he may be typing in it.
        if (!wants) return { ...place, asked: place.asked.filter((other) => other !== card) };
        return { open: place.open ?? card, asked: [...place.asked, card] };
      }),
    fold: () =>
      change(chat, (place) => {
        const left = without(place, (other) => other === card);
        return left === place || place.open !== card ? left : { ...left, open: null };
      }),
    close: () => change(chat, (place) => without(place, (other) => other === card)),
  };
}

/** Takes the place back from cards that are gone, with the plugin that drew them. */
export function keepCards(chat: string, cards: ReadonlySet<string>): void {
  change(chat, (place) => without(place, (card) => !cards.has(card)));
}

function without(place: Place, leaves: (card: string) => boolean): Place {
  const isLeft = place.open !== null && leaves(place.open);
  if (!isLeft && !place.asked.some(leaves)) return place;
  const asked = place.asked.filter((card) => !leaves(card));
  return { open: isLeft ? (asked[0] ?? null) : place.open, asked };
}
