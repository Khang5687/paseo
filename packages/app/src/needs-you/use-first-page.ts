import { startTransition, useEffect, useState } from "react";

/** How many of a list to build now: the first ones, and all of them once those are drawn. */
export function useFirstPage(count: number, first: number): number {
  const [hasDrawn, setHasDrawn] = useState(false);
  useEffect(() => {
    // The first frame draws the first page, the second comes after it.
    const showAll = () => startTransition(() => setHasDrawn(true));
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(showAll);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return hasDrawn ? count : Math.min(first, count);
}
