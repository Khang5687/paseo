import type { PluginComposerCardPlace } from "@getpaseo/plugin/client";
import { create } from "zustand";

/** The one place for an open card above a chat's message box. */
interface Place {
  open: string | null;
  /** Whether he has seen it open. Until then it may still wait for him to stop typing. */
  isShown: boolean;
  /** Cards that asked to be open, the first one first. */
  asked: readonly string[];
}

const FREE: Place = { open: null, isShown: false, asked: [] };

/** By chat. Outlives the chat's tab, so he finds the card open that he left open. */
const usePlaces = create<Record<string, Place>>(() => ({}));

function change(chat: string, next: (place: Place) => Place): void {
  usePlaces.setState((places) => {
    const place = places[chat] ?? FREE;
    const changed = next(place);
    return changed === place ? places : { ...places, [chat]: changed };
  });
}

/** Whether the card has the place, and whether he has seen it there. */
export function useCardPlace(chat: string, card: string): "none" | "next" | "shown" {
  return usePlaces((places) => {
    const place = places[chat];
    if (place?.open !== card) return "none";
    return place.isShown ? "shown" : "next";
  });
}

/** From here on the card stays, also when he types. */
export function cardIsShown(chat: string, card: string): void {
  change(chat, (place) =>
    place.open !== card || place.isShown ? place : { ...place, isShown: true },
  );
}

export function cardPlace(chat: string, card: string): Omit<PluginComposerCardPlace, "isOpen"> {
  const isCard = (other: string) => other === card;
  return {
    open: () =>
      change(chat, (place) =>
        place.open === card && place.isShown ? place : { ...place, open: card, isShown: true },
      ),
    wantsOpen: (wants) =>
      change(chat, (place) => {
        if (wants === place.asked.includes(card)) return place;
        if (wants) return { ...place, open: place.open ?? card, asked: [...place.asked, card] };
        // An open card stays until it closes itself: he may be typing in it.
        if (place.open !== card || !place.isShown) return without(place, isCard);
        return { ...place, asked: place.asked.filter((other) => other !== card) };
      }),
    fold: () =>
      change(chat, (place) => {
        const left = without(place, isCard);
        return place.open === card ? { ...left, open: null, isShown: false } : left;
      }),
    close: () => change(chat, (place) => without(place, isCard)),
  };
}

/** Takes the place back from cards that are gone, with the plugin that drew them. */
export function keepCards(chat: string, cards: ReadonlySet<string>): void {
  change(chat, (place) => without(place, (card) => !cards.has(card)));
}

/** The place without these cards. The next one that asked follows an open one. */
function without(place: Place, leaves: (card: string) => boolean): Place {
  const isLeft = place.open !== null && leaves(place.open);
  if (!isLeft && !place.asked.some(leaves)) return place;
  const asked = place.asked.filter((card) => !leaves(card));
  return isLeft ? { open: asked[0] ?? null, isShown: false, asked } : { ...place, asked };
}
