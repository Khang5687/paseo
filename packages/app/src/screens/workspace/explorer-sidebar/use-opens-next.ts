import { useEffect, useState } from "react";

export const OPENS_NEXT_DELAY_MS = 1000;

/**
 * Whether the closed drawer of a workspace keeps its content ready. It follows the workspace a
 * moment later, so building that content or letting it go never falls into the tap that opened a
 * chat, or left it for another page.
 */
export function useOpensNext(canOpen: boolean): boolean {
  const [opensNext, setOpensNext] = useState(false);
  useEffect(() => {
    if (opensNext === canOpen) return;
    const timer = setTimeout(() => setOpensNext(canOpen), OPENS_NEXT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [canOpen, opensNext]);
  return opensNext;
}
