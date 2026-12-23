import { createContext, useCallback, useContext, useEffect, useSyncExternalStore } from "react";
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

/** After an app start this long, the open chat is on screen, on a slow phone too. */
const REST_DELAY_MS = 10_000;

/**
 * Builds the rest of the rows once the app is up. Sooner, each small step would cut in between the
 * steps that load the open chat, and make the views it is added to a longer list to commit.
 */
export function useBuildRestLater(nearRows: NearRows): void {
  useEffect(() => {
    const timer = setTimeout(nearRows.start, REST_DELAY_MS);
    return () => {
      clearTimeout(timer);
      nearRows.stop();
    };
  }, [nearRows]);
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
