import { useEffect, useState } from "react";

/**
 * How many of a list to build now: the first ones, then one more in each frame. Plain updates, not
 * a transition: a transition starts again at every other update of the app, for up to five seconds.
 */
export function useFirstPage(count: number, first: number): number {
  const [built, setBuilt] = useState(() => (count <= first ? Infinity : first));
  useEffect(() => {
    if (built === Infinity) return;
    const next = built + 1;
    const frame = requestAnimationFrame(() => setBuilt(next < count ? next : Infinity));
    return () => cancelAnimationFrame(frame);
  }, [built, count]);
  return Math.min(built, count);
}
