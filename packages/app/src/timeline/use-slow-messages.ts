import { useEffect, useState } from "react";

/** How long a chat may wait for a finished turn's messages before it says so. */
export const SLOW_MESSAGES_DELAY_MS = 2000;

/** True once the wait has lasted long enough to name. A fast link catches up before that. */
export function useSlowMessages(isAwaitingMessages: boolean): boolean {
  const [isSlow, setIsSlow] = useState(false);
  useEffect(() => {
    if (!isAwaitingMessages) return undefined;
    const timer = setTimeout(() => setIsSlow(true), SLOW_MESSAGES_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setIsSlow(false);
    };
  }, [isAwaitingMessages]);
  return isAwaitingMessages && isSlow;
}
