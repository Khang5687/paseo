import { useCallback, useState, type ReactNode } from "react";
import type { LayoutChangeEvent, StyleProp, ViewStyle } from "react-native";
import {
  useAnimatedReaction,
  useAnimatedScrollHandler,
  useSharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { ContentFade } from "@/components/ui/content-fade";
import type { ScrollFade } from "@/components/ui/content-fade/types";

const EDGE_EPSILON = 1;
const FADE_WIDTH = 24;

/** The sides where more of the row is scrolled out of sight. */
interface HiddenSides {
  left: boolean;
  right: boolean;
}

export interface HorizontalViewportRange {
  x: number;
  width: number;
}

export function useHorizontalScrollBoundary(options?: {
  onViewportChange?: (range: HorizontalViewportRange) => void;
  onScrollMetrics?: (offset: number, contentWidth: number, viewportWidth: number) => void;
}) {
  const offset = useSharedValue(0);
  const viewportWidth = useSharedValue(0);
  const contentWidth = useSharedValue(0);
  const onViewportChange = options?.onViewportChange;
  const onScrollMetrics = options?.onScrollMetrics;
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const width = event.nativeEvent.layout.width;
      viewportWidth.value = width;
      if (onViewportChange) {
        onViewportChange({ x: offset.value, width });
      }
    },
    [offset, onViewportChange, viewportWidth],
  );
  const onContentSizeChange = useCallback(
    (width: number) => {
      contentWidth.value = width;
    },
    [contentWidth],
  );
  const onScroll = useAnimatedScrollHandler(
    (event) => {
      const x = event.contentOffset.x;
      const width = event.layoutMeasurement.width;
      const content = event.contentSize.width;
      offset.value = x;
      viewportWidth.value = width;
      contentWidth.value = content;
      if (onViewportChange) {
        scheduleOnRN(onViewportChange, { x, width });
      }
      if (onScrollMetrics) {
        scheduleOnRN(onScrollMetrics, x, content, width);
      }
    },
    [onScrollMetrics, onViewportChange],
  );
  const [hidden, setHidden] = useState<HiddenSides>({ left: false, right: false });
  const showHidden = useCallback((left: boolean, right: boolean) => setHidden({ left, right }), []);
  // The row renders when it reaches or leaves an end, not while it scrolls between them.
  useAnimatedReaction(
    () => ({
      left: offset.value > EDGE_EPSILON,
      right: offset.value + viewportWidth.value < contentWidth.value - EDGE_EPSILON,
    }),
    (now, before) => {
      if (now.left === before?.left && now.right === before.right) return;
      scheduleOnRN(showHidden, now.left, now.right);
    },
    [contentWidth, offset, showHidden, viewportWidth],
  );
  return { onLayout, onContentSizeChange, onScroll, hidden };
}

/** Fades a scrolling row out at each side where it goes on. */
export function HorizontalScrollFade({
  hidden,
  style,
  children,
}: {
  hidden: HiddenSides;
  /** The scroll view's size in its parent. */
  style: StyleProp<ViewStyle>;
  children: (fade: ScrollFade) => ReactNode;
}) {
  return (
    <ContentFade
      left={hidden.left ? FADE_WIDTH : 0}
      right={hidden.right ? FADE_WIDTH : 0}
      style={style}
    >
      {children}
    </ContentFade>
  );
}
