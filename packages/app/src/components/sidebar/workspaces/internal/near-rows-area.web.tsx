import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { View } from "react-native";
import { ROW_HEIGHTS } from "@/styles/density";
import { createNearRows, shownRowKeys } from "./near-rows";
import type { NearRowsAreaProps } from "./near-rows-area";
import { NearRowsContext, useBuildRestLater, whenIdle } from "./near-rows-context";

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

  useBuildRestLater(nearRows);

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
