import { useCallback, useState } from "react";

/**
 * An on/off choice remembered per key, for a component that stays mounted while what it shows
 * changes. Another key starts off, and coming back to a key finds its choice as it was left. A
 * setter made for an earlier key still sets that key's choice.
 */
export function useFlagPerKey(key: string): [boolean, (on: boolean) => void] {
  const [keysOn, setKeysOn] = useState<ReadonlySet<string>>(() => new Set());
  const set = useCallback(
    (on: boolean) =>
      setKeysOn((current) => {
        if (current.has(key) === on) return current;
        const next = new Set(current);
        if (on) next.add(key);
        else next.delete(key);
        return next;
      }),
    [key],
  );
  return [keysOn.has(key), set];
}
