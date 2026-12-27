import { useEffect, useMemo, useRef, useState } from "react";

/** A note that is on its way again within this time never shows. */
export const NOTE_SETTLE_MS = 1000;

/**
 * The notes that have waited long enough to be worth a pill. Most go into the running turn at
 * once, and a pill for each of them would blink all day in a chat with subagents. The notes that
 * stand there when the chat opens show at once.
 */
export function useSettledNotes<Note extends { id: string }>(
  notes: readonly Note[],
  isLoaded: boolean,
): readonly Note[] {
  const seenAt = useRef(new Map<string, number>());
  const wasLoaded = useRef(false);
  const [settledIds, setSettledIds] = useState<ReadonlySet<string>>(
    () => new Set(isLoaded ? notes.map((note) => note.id) : []),
  );
  useEffect(() => {
    const seen = seenAt.current;
    const now = performance.now();
    const present = new Set(notes.map((note) => note.id));
    for (const id of seen.keys()) if (!present.has(id)) seen.delete(id);
    for (const id of present) {
      if (!seen.has(id)) seen.set(id, wasLoaded.current ? now : now - NOTE_SETTLE_MS);
    }
    if (isLoaded) wasLoaded.current = true;

    const settle = () => {
      const time = performance.now();
      const next = [...seen].filter(([, at]) => time - at >= NOTE_SETTLE_MS).map(([id]) => id);
      setSettledIds((current) =>
        next.length === current.size && next.every((id) => current.has(id))
          ? current
          : new Set(next),
      );
    };
    settle();
    const waits = [...seen.values()].map((at) => at + NOTE_SETTLE_MS - now).filter((ms) => ms > 0);
    const timers = waits.map((ms) => setTimeout(settle, ms));
    return () => timers.forEach(clearTimeout);
  }, [isLoaded, notes]);
  return useMemo(() => notes.filter((note) => settledIds.has(note.id)), [notes, settledIds]);
}
