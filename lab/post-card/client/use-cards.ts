import { useSubscription } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { openPosts, type PostCard } from "../shared/post";
import { isGone, needsHim } from "./wording";

const TICK_MS = 20_000;

interface Snapshot {
  cards: PostCard[];
  /** Host clock minus this device's clock, so an age is right on a phone whose clock is off. */
  skew: number;
}

export function useCards(): { cards: PostCard[]; now: number; ready: boolean } {
  const [{ cards, skew }, setSnapshot] = useState<Snapshot>({ cards: [], skew: 0 });
  const [ready, setReady] = useState(false);
  const [clock, setClock] = useState(Date.now);
  useSubscription(openPosts, {}, (event) => {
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
  return { cards: cards.filter((card) => !isGone(card, now)), now, ready };
}

/** How many posts need the owner, for the Needs you number. */
export function useOpenCount(): number {
  const [count, setCount] = useState(0);
  useSubscription(openPosts, {}, ({ cards }) => setCount(cards.filter(needsHim).length));
  return count;
}
