import { useEffect, useState } from "react";

/** After a chat opens, or its Changes panel closes: that comes first. */
export const FIRST_FILE_DELAY_MS = 1500;

/**
 * Whether a hidden Changes panel may have its first file kept ready, so it opens with its first
 * screen drawn.
 */
export function useFirstFileAhead(opensNext: boolean): boolean {
  const [isDue, setIsDue] = useState(false);
  useEffect(() => {
    if (!opensNext) return;
    const timer = setTimeout(() => setIsDue(true), FIRST_FILE_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setIsDue(false);
    };
  }, [opensNext]);
  return opensNext && isDue;
}
