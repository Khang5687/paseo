import type { SendCard } from "../shared/approval";
import { useOpenCard } from "./card-memory";
import { takePlace, useIsCovered } from "./open-place";
import { useCards } from "./use-cards";
import { needsHim } from "./wording";

/** The sends one chat asked for, and which one stands open. Its card and its pill read the same answer here. */
export function useChatSends(agentId: string) {
  const { cards, now, skew, ready } = useCards();
  const mine = cards.filter((card) => card.agentId === agentId);
  const {
    openKey,
    opened,
    open: openByKey,
  } = useOpenCard(mine.filter((card) => card.state !== "sent").map((card) => ({ key: keyOf(card), id: card.id, quiet: !needsHim(card) || leaves(card) })));
  const chosen = mine.find((card) => keyOf(card) === openKey);
  // His tap on Send is done with the card, so it folds at once. It keeps its turn: the next one must not come up
  // under his finger. Trouble opens it again.
  const full = chosen?.state === "sending" && !opened ? undefined : chosen;
  return {
    mine,
    now,
    skew,
    ready,
    opened,
    full,
    /** Those the pill stands for. */
    rest: useIsCovered(agentId) ? mine : mine.filter((card) => card !== full),
    needs: mine.filter((card) => needsHim(card) && card.state !== "sending").map(keyOf),
    foldAll: () => openByKey(null),
    open: (card: SendCard) => {
      openByKey(keyOf(card));
      takePlace(agentId);
    },
  };
}

/** On its way without a tap of his now, so it takes no other card's turn. */
const leaves = ({ state, byItself }: SendCard): boolean => state === "sending" && byItself;

/** The countdown and each failure show in full, also after he folded the ask or the failure before. */
function keyOf({ id, state, stateAt }: SendCard): string {
  if (state === "holding") return `${id} holding`;
  return state === "failed" || state === "unknown" ? `${id} ${state} ${stateAt}` : id;
}
