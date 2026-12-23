import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import { useSidebarModelStores } from "./model-provider";
import type { NearRows } from "./near-rows";

export const NearRowsContext = createContext<NearRows | null>(null);

export function whenIdle(step: () => void): () => void {
  // Safari has no idle callback.
  if (typeof requestIdleCallback !== "function") {
    const timer = setTimeout(step, 50);
    return () => clearTimeout(timer);
  }
  const handle = requestIdleCallback(step, { timeout: 500 });
  return () => cancelIdleCallback(handle);
}

/** The open chat's row counts as near: a folded or cut list still shows it. */
export function useIsNearRow(key: string): boolean {
  const nearRows = useContext(NearRowsContext);
  const { selectionStore } = useSidebarModelStores();
  const subscribe = useCallback(
    (listener: () => void) => {
      const stopRows = nearRows?.subscribe(listener);
      const stopSelection = selectionStore.subscribeKey(key, listener);
      return () => {
        stopRows?.();
        stopSelection();
      };
    },
    [key, nearRows, selectionStore],
  );
  const getSnapshot = useCallback(
    () => !nearRows || nearRows.isNear(key) || selectionStore.isKeySelected(key),
    [key, nearRows, selectionStore],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
