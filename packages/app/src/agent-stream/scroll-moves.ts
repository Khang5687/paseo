/** Less than this is a row that got its height, or a thumb at rest. */
const MOVE_PX = 24;

/** Tells that the chat moved, for what shows only while it does. Costs no render. */
export interface ScrollMoves {
  report: (offsetY: number) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createScrollMoves(): ScrollMoves {
  const listeners = new Set<() => void>();
  let last: number | null = null;
  return {
    report(offsetY) {
      if (last !== null && Math.abs(offsetY - last) < MOVE_PX) return;
      const isFirst = last === null;
      last = offsetY;
      if (isFirst) return;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
