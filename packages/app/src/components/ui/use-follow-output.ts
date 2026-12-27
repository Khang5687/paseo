import { useCallback, useEffect, useMemo, useRef } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollView } from "react-native";

/** Within this distance of the end, new output keeps the view pinned to the bottom. */
const PINNED_SLOP = 16;

/**
 * Props for a `ScrollView` whose text grows at its end: it opens at the newest line and follows it,
 * until the reader scrolls up. Back at the end, it follows again.
 */
export function useFollowOutput() {
  const scroll = useRef<ScrollView>(null);
  const pinned = useRef(true);
  const offset = useRef(0);
  const nextFrame = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      if (nextFrame.current !== undefined) cancelAnimationFrame(nextFrame.current);
    },
    [],
  );
  const trackPinned = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const atEnd = contentOffset.y + layoutMeasurement.height >= contentSize.height - PINNED_SLOP;
    // Only a reader goes up. An event that is short of the end by itself is the output growing.
    if (atEnd) pinned.current = true;
    else if (contentOffset.y < offset.current) pinned.current = false;
    offset.current = contentOffset.y;
  }, []);
  const followOutput = useCallback(() => {
    const toEnd = () => {
      if (pinned.current) scroll.current?.scrollToEnd({ animated: false });
    };
    toEnd();
    // Android may run that before it gives the text its new height, and stop short of the end: at
    // the first line when all the output came at once. By the next frame the height is there.
    if (nextFrame.current !== undefined) cancelAnimationFrame(nextFrame.current);
    nextFrame.current = requestAnimationFrame(toEnd);
  }, []);
  return useMemo(
    () => ({
      ref: scroll,
      onScroll: trackPinned,
      // Above 16, Android drops the last event of a flick, which says he is at the end again.
      scrollEventThrottle: 16,
      onContentSizeChange: followOutput,
    }),
    [followOutput, trackPinned],
  );
}
