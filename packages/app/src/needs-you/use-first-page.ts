import { startTransition, useEffect, useState } from "react";

/** How many of a list to build now: the ones that fill a screen first, all of them once those are drawn. */
export function useFirstPage(count: number, first: number): number {
  const [hasDrawn, setHasDrawn] = useState(false);
  useEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => startTransition(() => setHasDrawn(true)));
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return hasDrawn ? count : Math.min(first, count);
}
