import { useCallback, useState } from "react";
import { createNameId } from "mnemonic-id";
import { generateDraftId } from "@/stores/draft-keys";
import type { CreationIdentity } from "./create-workspace";

/**
 * The ids this screen creates under. `renew` is for a creation the host refused: it answers the
 * same ids with that error from then on. A forked draft keeps the draft id it came with.
 */
export function useCreationIdentity(routeDraftId: string | undefined): {
  identity: CreationIdentity;
  renew: () => void;
} {
  const [identity, setIdentity] = useState(() => makeIdentity(routeDraftId));
  const renew = useCallback(() => setIdentity(makeIdentity(routeDraftId)), [routeDraftId]);
  return { identity, renew };
}

function makeIdentity(routeDraftId: string | undefined): CreationIdentity {
  return { draftId: routeDraftId ?? generateDraftId(), worktreeSlug: createNameId() };
}
