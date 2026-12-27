import type { PostCard } from "../shared/post";
import { takePlace, useIsCovered } from "./copied/open-place";
import { useOpenPost } from "./memory";
import { useCards } from "./use-cards";
import { isDone, needsHim } from "./wording";

/** The posts one chat asked for, and which one stands open. Its card and its pill read the same answer here. */
export function useChatPosts(agentId: string) {
  const { cards, now } = useCards();
  const mine = cards.filter((card) => card.agentId === agentId);
  const { openId, opened, show } = useOpenPost(
    mine.filter((card) => !isDone(card)).map((card) => card.id),
    mine.filter(needsHim).map((card) => card.id),
  );
  const full = mine.find((card) => card.id === openId);
  return {
    mine,
    now,
    opened,
    full,
    /** Those the pill stands for. */
    rest: useIsCovered(agentId) ? mine : mine.filter((card) => card !== full),
    needs: mine.filter(needsHim).map(({ id, state }) => `${id} ${state}`),
    foldAll: () => show(null),
    open: (card: PostCard) => {
      show(card.id);
      takePlace(agentId);
    },
  };
}
