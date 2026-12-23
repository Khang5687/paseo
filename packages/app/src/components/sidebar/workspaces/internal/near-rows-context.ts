import { createContext, useCallback, useContext, useEffect, useSyncExternalStore } from "react";
import { registerBeforeNavigateToWorkspaceListener } from "@/stores/navigation-active-workspace-store";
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

/** This long after an app start or a tap on a chat, the chat is on screen, on a slow phone too. */
const REST_DELAY_MS = 10_000;

/**
 * Builds the rest of the rows once the app is up. Sooner, each small step would cut in between the
 * steps that load the open chat, and make the views it is added to a longer list to commit. A chat
 * that is opened meanwhile stops them for as long again.
 */
export function useBuildRestLater(nearRows: NearRows): void {
  useEffect(() => {
    let timer = setTimeout(nearRows.start, REST_DELAY_MS);
    const pause = () => {
      clearTimeout(timer);
      nearRows.stop();
    };
    const stopListening = registerBeforeNavigateToWorkspaceListener(() => {
      pause();
      timer = setTimeout(nearRows.start, REST_DELAY_MS);
    });
    return () => {
      stopListening();
      pause();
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
