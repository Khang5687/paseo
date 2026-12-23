import { useCallback, useLayoutEffect, useState, type ReactNode } from "react";
import { Dimensions, View, type StyleProp, type ViewStyle } from "react-native";
import { ROW_HEIGHTS } from "@/styles/density";
import { createNearRows, shownRowKeys } from "./near-rows";
import { NearRowsContext, useBuildRestLater, whenIdle } from "./near-rows-context";
import type { SidebarSection } from "./types";

export interface NearRowsAreaProps {
  sections: readonly SidebarSection[];
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}

/**
 * On a phone the sidebar starts closed, yet its rows are built before the open chat gets its turn.
 * One screen of rows is ready at once, so a drawer pulled open right away is never empty; the rest
 * follow once the app is up. A finger on the list builds as far as a fling can reach, then the rest.
 */
export function NearRowsArea({ sections, style, children }: NearRowsAreaProps) {
  const [nearRows] = useState(() =>
    createNearRows({
      rowHeight: ROW_HEIGHTS.touch,
      firstRows: Math.ceil(Dimensions.get("window").height / ROW_HEIGHTS.touch),
      whenIdle,
    }),
  );

  useLayoutEffect(() => {
    nearRows.setOrder(shownRowKeys(sections));
  }, [nearRows, sections]);

  useBuildRestLater(nearRows);

  const handleTouchStart = useCallback(() => {
    nearRows.scrolled({ top: 0, height: Dimensions.get("window").height });
    nearRows.start();
  }, [nearRows]);

  return (
    <NearRowsContext value={nearRows}>
      <View style={style} onTouchStart={handleTouchStart}>
        {children}
      </View>
    </NearRowsContext>
  );
}
