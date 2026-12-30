import { useSubscription } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { allCards, openCards, type SendCard } from "../shared/approval";
import { isGone, needsHim } from "./wording";

const TICK_MS = 20_000;

interface Snapshot {
  cards: SendCard[];
  /** Host clock minus this device's clock, so an age is right on a phone whose clock is off. */
  skew: number;
}

export interface Cards {
  cards: SendCard[];
  /** The host's clock, a few seconds behind. */
  now: number;
  skew: number;
  /** Something came from the host. */
  ready: boolean;
}

/** The open sends, or with `all` the ended ones of the last week too. */
export function useCards(all = false): Cards {
  const [{ cards, skew }, setSnapshot] = useState<Snapshot>({ cards: [], skew: 0 });
  const [ready, setReady] = useState(false);
  const [clock, setClock] = useState(Date.now);
  useSubscription(all ? allCards : openCards, {}, (event) => {
    setReady(true);
    setClock(Date.now());
    setSnapshot({ cards: event.cards, skew: event.now - Date.now() });
  });
  const ticking = cards.length > 0;
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setClock(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [ticking]);
  const now = clock + skew;
  return { cards: all ? cards : cards.filter((card) => !isGone(card, now)), now, skew, ready };
}

/** How many sends need the owner now, for the Needs you number. */
export function useOpenCount(): number {
  const [count, setCount] = useState(0);
  useSubscription(openCards, {}, ({ cards }) => setCount(cards.filter(needsHim).length));
  return count;
}

/** What goes out by itself, beside the way to the Sends page. */
export function useSendsNote(): string | null {
  const [note, setNote] = useState<string | null>(null);
  useSubscription(openCards, {}, ({ cards }) => {
    const count = (state: SendCard["state"]) => cards.filter((card) => card.state === state).length;
    const [edits, scheduled, armed] = [count("rewriting"), count("scheduled"), count("armed")];
    const parts = [
      ...(edits > 0 ? [`${edits} with the agent`] : []),
      ...(scheduled > 0 ? [`${scheduled} scheduled`] : []),
      ...(armed > 0 ? [`${armed} ${armed === 1 ? "waits" : "wait"} for a job`] : []),
    ];
    setNote(parts.join(" · ") || null);
  });
  return note;
}
