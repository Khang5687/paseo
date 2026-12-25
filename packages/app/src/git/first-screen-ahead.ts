import { useEffect, useState } from "react";
import { useScheduleAfterCalm } from "@/mobile-panels/after-calm";

/** After the Changes panel closes: that comes first. */
export const FIRST_SCREEN_DELAY_MS = 500;

/**
 * Whether a hidden Changes panel may have its first screen of files kept ready, so it opens with
 * them drawn. It never starts while the chat list is open: his next tap is there.
 */
export function useFirstScreenAhead(opensNext: boolean): boolean {
  const [isDue, setIsDue] = useState(false);
  const scheduleAfterCalm = useScheduleAfterCalm();
  useEffect(() => (opensNext ? () => setIsDue(false) : undefined), [opensNext]);
  useEffect(() => {
    if (!opensNext || isDue) return;
    return scheduleAfterCalm(FIRST_SCREEN_DELAY_MS, () => setIsDue(true));
  }, [isDue, opensNext, scheduleAfterCalm]);
  return opensNext && isDue;
}
