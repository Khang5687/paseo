import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { View } from "react-native";
import { ROW_HEIGHTS } from "@/styles/density";
import { useSidebarModelStores } from "./model-provider";
import { createNearRows, shownRowKeys, type NearRows } from "./near-rows";
import type { NearRowsAreaProps } from "./near-rows-area";

const NearRowsContext = createContext<NearRows | null>(null);

function whenIdle(step: () => void): () => void {
  // Safari has no idle callback.
  if (typeof requestIdleCallback !== "function") {
    const timer = setTimeout(step, 50);
    return () => clearTimeout(timer);
  }
  const handle = requestIdleCallback(step, { timeout: 500 });
  return () => cancelIdleCallback(handle);
}

/**
 * The web list has no virtual list under it, so it builds its far rows later: `near-rows.ts`.
 * A scroll builds the rows it brings close in the same frame, so no row shows up empty.
 */
export function NearRowsArea({ sections, style, children }: NearRowsAreaProps) {
  const areaRef = useRef<View>(null);
  const [nearRows] = useState(() =>
    createNearRows({
      rowHeight: ROW_HEIGHTS.pointer,
      firstRows: Math.ceil((window.innerHeight * 1.5) / ROW_HEIGHTS.pointer),
      whenIdle,
    }),
  );

  useLayoutEffect(() => {
    nearRows.setOrder(shownRowKeys(sections));
  }, [nearRows, sections]);

  useEffect(() => nearRows.start(), [nearRows]);

  useEffect(() => {
    const area = areaRef.current as unknown as HTMLElement | null;
    if (!area) return;
    const onScroll = ({ target }: Event) => {
      if (!(target instanceof HTMLElement)) return;
      const { scrollTop, clientHeight } = target;
      flushSync(() => nearRows.scrolled({ top: scrollTop, height: clientHeight }));
    };
    // `scroll` does not bubble; the list's scroll view is somewhere below.
    const options = { capture: true, passive: true };
    area.addEventListener("scroll", onScroll, options);
    return () => area.removeEventListener("scroll", onScroll, options);
  }, [nearRows]);

  return (
    <NearRowsContext value={nearRows}>
      <View ref={areaRef} style={style}>
        {children}
      </View>
    </NearRowsContext>
  );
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
