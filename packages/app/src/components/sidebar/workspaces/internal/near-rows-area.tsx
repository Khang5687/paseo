import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Dimensions,
  View,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useIsCompactFormFactor } from "@/constants/layout";
import { subscribeNativeUserActivity } from "@/hooks/native-user-activity";
import { SettledPanelContext } from "@/mobile-panels/settled-panel";
import type { MobilePanelSelection } from "@/stores/panel-store";
import { ROW_HEIGHTS } from "@/styles/density";
import { createNearRows, shownRowKeys } from "./near-rows";
import { NearRowsContext, REST_DELAY_MS, useBuildRestLater, whenIdle } from "./near-rows-context";
import type { SidebarSection } from "./types";

/** A finger that moved less than this, in points, may still be a tap. */
const TAP_SLOP = 4;
/** A tap that opens a chat has done so by now. */
const TAP_MS = 1000;

export interface NearRowsAreaProps {
  sections: readonly SidebarSection[];
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}

/**
 * On a phone the sidebar starts closed, yet its rows are built before the open chat gets its turn.
 * One screen of rows is ready at once, so a drawer pulled open right away is never empty; the rest
 * follow once the drawer is open or the app is up. A finger on the list stops them: when it is a tap
 * it opens a chat, and that chat needs the time. When it starts to scroll, the rows as far as a
 * fling can reach are built at once, then the rest.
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

  const buildRestIn = useBuildRestLater(nearRows);
  const settledPanel = useContext(SettledPanelContext);
  useEffect(() => {
    const buildWhenOpen = ({ target }: MobilePanelSelection) => {
      if (target === "agent-list") buildRestIn(0);
    };
    buildWhenOpen(settledPanel.getState());
    return settledPanel.subscribe(buildWhenOpen);
  }, [buildRestIn, settledPanel]);

  // While he types or scrolls a chat, the steps would hold up his letters and frames. An open list
  // needs its rows, and beside a wide screen the list is always open.
  const isDrawer = useIsCompactFormFactor();
  useEffect(() => {
    if (!isDrawer) return;
    return subscribeNativeUserActivity(() => {
      if (settledPanel.getState().target !== "agent-list") buildRestIn(REST_DELAY_MS);
    });
  }, [buildRestIn, isDrawer, settledPanel]);

  const fingerStart = useRef(0);
  const handleTouchStart = useCallback(
    (event: GestureResponderEvent) => {
      fingerStart.current = event.nativeEvent.touches[0].pageY;
      buildRestIn(TAP_MS);
    },
    [buildRestIn],
  );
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
