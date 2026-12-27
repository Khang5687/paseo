import type { PostCard } from "../shared/post";
import { takePlace, useIsCovered } from "./copied/open-place";
import { editKey, useOpenPost } from "./memory";
import { useCards } from "./use-cards";
import { isDone, needsHim } from "./wording";

/** The posts one chat asked for, and which one stands open. Its card and its pill read the same answer here. */
export function useChatPosts(agentId: string) {
  const { cards, now, ready } = useCards();
  const mine = cards.filter((card) => card.agentId === agentId);
  const { openKey, opened, show } = useOpenPost(
    mine.filter((card) => !isDone(card)).map((card) => ({ key: keyOf(card), typingKey: editKey(card), quiet: !needsHim(card) })),
  );
  const full = mine.find((card) => keyOf(card) === openKey);
  return {
    mine,
    now,
    ready,
    opened,
    full,
    /** Those the pill stands for. */
    rest: useIsCovered(agentId) ? mine : mine.filter((card) => card !== full),
    needs: mine.filter(needsHim).map(keyOf),
    foldAll: () => show(null),
    open: (card: PostCard) => {
      show(keyOf(card));
      takePlace(agentId);
    },
  };
}

/** Each failure, or yes that ran out, shows in full, also after he folded the ask or the failure before. */
function keyOf(card: PostCard): string {
  const { id, state, stateAt, error } = card;
  const isPlain = state === "waiting" ? !error : state === "copied" || !needsHim(card);
  return isPlain ? id : `${id} ${state} ${stateAt}`;
}
