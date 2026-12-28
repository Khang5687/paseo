import { useCallback, useMemo, useRef, useState } from "react";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { EdgeFade } from "@/components/ui/edge-fade";
import type { DragScrollContainerBinding } from "@/dnd";

type ScrollProps = DragScrollContainerBinding["scrollProps"];

/** Layouts round, so a body scrolled to its end can stop a hair short of it. */
const END_EPSILON = 1;

/**
 * Dissolves the bottom edge of a sheet's body while there is more to scroll to. Spread the returned
 * `scrollProps` on the scroller in place of the ones passed in, and draw the fade over it. Renders
 * only when the scroller reaches or leaves its end.
 */
export function useMoreBelow(scrollProps: ScrollProps, enabled = false) {
  const [moreBelow, setMoreBelow] = useState(false);
  const metrics = useRef({ offset: 0, content: 0, viewport: 0 });
  const update = useCallback((patch: Partial<typeof metrics.current>) => {
    const { offset, content, viewport } = Object.assign(metrics.current, patch);
    setMoreBelow(viewport > 0 && offset + viewport < content - END_EPSILON);
  }, []);
  const measuringProps = useMemo<ScrollProps>(
    () => ({
      onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        scrollProps.onScroll(event);
        const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
        update({
          offset: contentOffset.y,
          content: contentSize.height,
          viewport: layoutMeasurement.height,
        });
      },
      onContentSizeChange: (width: number, height: number) => {
        scrollProps.onContentSizeChange(width, height);
        update({ content: height });
      },
      onLayout: (event: LayoutChangeEvent) => {
        scrollProps.onLayout(event);
        update({ viewport: event.nativeEvent.layout.height });
      },
      scrollEventThrottle: scrollProps.scrollEventThrottle,
    }),
    [scrollProps, update],
  );
  return {
    scrollProps: enabled ? measuringProps : scrollProps,
    moreBelowFade:
      enabled && moreBelow ? (
        <EdgeFade
          edge="bottom"
          solidFraction={0}
          backdrop="surface0"
          style={styles.fade}
          testID="more-below-fade"
        />
      ) : null,
  };
}

const styles = StyleSheet.create((theme) => ({
  fade: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: theme.spacing[12],
  },
}));
