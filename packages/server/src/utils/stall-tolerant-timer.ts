const SLICES = 10;

/**
 * Calls back after `delayMs` in which the event loop was free to work. After a stall the event loop
 * runs overdue timers before it reads what arrived meanwhile, so one long timer reports "no answer"
 * for an answer that is already waiting. Here a stall uses up one slice, however long it lasts, and
 * the waiting input is read between the slices. Returns a cancel function.
 */
export function startStallTolerantTimer(delayMs: number, callback: () => void): () => void {
  let remaining = SLICES;
  let timer: NodeJS.Timeout;
  const next = (): void => {
    if (remaining === 0) {
      callback();
      return;
    }
    remaining -= 1;
    timer = setTimeout(next, delayMs / SLICES);
    timer.unref?.();
  };
  next();
  return () => clearTimeout(timer);
}
