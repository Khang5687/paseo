import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { CheckoutDiffSnapshot } from "./diff-snapshot";

/** After a chat opens: the chat itself comes first. */
export const FIRST_ASK_MS = 1500;
/** After the files changed: an agent at work changes them again and again. */
export const NEXT_ASK_MS = 10_000;

/**
 * Whether a hidden Changes panel may ask for the first file now, so it opens with its first screen
 * drawn. `changes` tells one state of the working tree from the next; null when there is nothing to
 * show or the panel is not the one that opens next. A first file fetched for an older state is
 * dropped at once. A whole diff from an earlier visit is left alone: the panel opens on it already.
 */
export function useFirstFileAhead({
  changes,
  queryKey,
}: {
  changes: string | null;
  queryKey: QueryKey;
}): boolean {
  const queryClient = useQueryClient();
  const [askedFor, setAskedFor] = useState<string | null>(null);
  useEffect(() => {
    if (changes === null) {
      setAskedFor(null);
      return;
    }
    if (changes === askedFor) return;
    const kept = queryClient.getQueryData<CheckoutDiffSnapshot>(queryKey);
    if (kept && !kept.entries) return;
    if (kept) void queryClient.resetQueries({ queryKey, exact: true });
    const timer = setTimeout(
      () => setAskedFor(changes),
      askedFor === null ? FIRST_ASK_MS : NEXT_ASK_MS,
    );
    return () => clearTimeout(timer);
  }, [askedFor, changes, queryClient, queryKey]);
  return changes !== null && changes === askedFor;
}
