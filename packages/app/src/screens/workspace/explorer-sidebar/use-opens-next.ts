import { useEffect, useState } from "react";
import { useScheduleAfterCalm } from "@/mobile-panels/after-calm";

export const OPENS_NEXT_DELAY_MS = 1000;

/**
 * Whether the closed drawer of a workspace keeps its content ready. It follows the workspace a
 * moment later, and not while the chat list is open or a chat opens: building that content or
 * letting it go must not fall into his tap.
 */
export function useOpensNext(canOpen: boolean): boolean {
  const [opensNext, setOpensNext] = useState(false);
  const scheduleAfterCalm = useScheduleAfterCalm();
  useEffect(() => {
    if (opensNext === canOpen) return;
    return scheduleAfterCalm(OPENS_NEXT_DELAY_MS, () => setOpensNext(canOpen));
  }, [canOpen, opensNext, scheduleAfterCalm]);
  return opensNext;
}
