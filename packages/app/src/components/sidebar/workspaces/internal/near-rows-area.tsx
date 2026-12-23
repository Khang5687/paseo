import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Dimensions,
  View,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { ROW_HEIGHTS } from "@/styles/density";
import { createNearRows, shownRowKeys } from "./near-rows";
import { NearRowsContext, useBuildRestLater, whenIdle } from "./near-rows-context";
import type { SidebarSection } from "./types";

/** A finger that moved less than this, in points, may still be a tap. */
const TAP_SLOP = 4;

export interface NearRowsAreaProps {
  sections: readonly SidebarSection[];
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}

/**
 * On a phone the sidebar starts closed, yet its rows are built before the open chat gets its turn.
 * One screen of rows is ready at once, so a drawer pulled open right away is never empty; the rest
 * follow once the app is up. A finger that starts to scroll builds as far as a fling can reach,
 * then the rest. A tap builds nothing: it opens a chat, and that chat needs the time.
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

  const fingerStart = useRef(0);
  const handleTouchStart = useCallback((event: GestureResponderEvent) => {
    fingerStart.current = event.nativeEvent.touches[0].pageY;
  }, []);
  const buildAhead = useCallback(() => {
    nearRows.scrolled({ top: 0, height: Dimensions.get("window").height });
    nearRows.start();
  }, [nearRows]);
  const handleTouchMove = useCallback(
    (event: GestureResponderEvent) => {
      const moved = event.nativeEvent.touches[0].pageY - fingerStart.current;
      if (Math.abs(moved) > TAP_SLOP) buildAhead();
    },
    [buildAhead],
  );

  return (
    <NearRowsContext value={nearRows}>
      <View
        style={style}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        // A native scroll takes the finger over and cancels the touch.
        onTouchCancel={buildAhead}
      >
        {children}
      </View>
    </NearRowsContext>
  );
}
