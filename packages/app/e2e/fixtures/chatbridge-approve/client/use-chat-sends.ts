import type { SendCard } from "../shared/approval";
import { useOpenCard } from "./card-memory";
import { useCards } from "./use-cards";
import { needsHim } from "./wording";

/** The sends one chat asked for, and which one stands open. Its card and its pill read the same answer here. */
export function useChatSends(agentId: string) {
  const { cards, now, skew } = useCards();
  const mine = cards.filter((card) => card.agentId === agentId);
  const {
    openKey,
    opened,
    open: openByKey,
  } = useOpenCard(mine.filter((card) => card.state !== "sent").map((card) => ({ key: keyOf(card), quiet: !needsHim(card) })));
  const chosen = mine.find((card) => keyOf(card) === openKey);
  return {
    mine,
    now,
    skew,
    opened,
    // His tap on Send is done with the card, so it folds at once. It keeps its turn: the next one must not come up
    // under his finger. Trouble opens it again.
    full: chosen?.state === "sending" && !opened ? undefined : chosen,
    /** Null folds them all. */
    open: (card: SendCard | null) => openByKey(card && keyOf(card)),
  };
}

/** The countdown shows in full, also after he folded the ask. */
const keyOf = (card: SendCard): string => (card.state === "holding" ? `${card.id} holding` : card.id);
