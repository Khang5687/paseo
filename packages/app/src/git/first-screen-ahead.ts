import { useEffect, useState } from "react";

/** After a chat opens, or its Changes panel closes: that comes first. */
export const FIRST_SCREEN_DELAY_MS = 1500;

/**
 * Whether a hidden Changes panel may have its first screen of files kept ready, so it opens with
 * them drawn.
 */
export function useFirstScreenAhead(opensNext: boolean): boolean {
  const [isDue, setIsDue] = useState(false);
  useEffect(() => {
    if (!opensNext) return;
    const timer = setTimeout(() => setIsDue(true), FIRST_SCREEN_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setIsDue(false);
    };
  }, [opensNext]);
  return opensNext && isDue;
}
