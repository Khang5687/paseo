import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Text, type LayoutChangeEvent } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { SPACING } from "@/styles/theme";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { formatMessageTimestamp } from "@/utils/time";
import { clearOfHeaderFade } from "../top-overlay";
import { scrubOffset, type ScrubTrack } from "./scrub";
import type { ScrubPick } from "./use-scrub";

const MAX_WIDTH = 320;
/** The bubble ends above the finger's middle, so a thumb from either side leaves it in view. */
const RISE = 12;

/** The message under the finger, beside the handle or the lines. */
export function ScrubBubble({
  pick,
  position,
  track,
  trackTop,
  side,
  sideInset,
  paneWidth,
  topInset,
}: {
  pick: ScrubPick;
  position: SharedValue<number>;
  track: SharedValue<ScrubTrack>;
  /** Where the middle of the first message's place is in the pane. */
  trackTop: number;
  side: "left" | "right";
  sideInset: number;
  paneWidth: number;
  topInset: number;
}) {
  const { t } = useTranslation();
  const height = useSharedValue(0);
  const measure = useCallback(
    (event: LayoutChangeEvent) => {
      height.value = event.nativeEvent.layout.height;
    },
    [height],
  );
  const highest = clearOfHeaderFade(topInset);
  const place = useAnimatedStyle(() => ({
    opacity: height.value > 0 ? 1 : 0,
    transform: [
      {
        translateY: Math.max(
          highest,
          trackTop + scrubOffset(position.value, track.value) - RISE - height.value,
        ),
      },
    ],
  }));
  const message = pick.messages[pick.index];
  if (!message) return null;
  const at = formatMessageTimestamp(new Date(message.at));
  return (
    <Animated.View
      pointerEvents="none"
      onLayout={measure}
      style={[
        styles.bubble,
        inlineUnistylesStyle({
          [side]: sideInset,
          width: Math.min(MAX_WIDTH, paneWidth - sideInset - SPACING[3]),
        }),
        place,
      ]}
      testID="chat-outline-bubble"
    >
      <Text style={styles.meta} numberOfLines={1}>
        {message.number === null ? at : `${message.number} · ${at}`}
      </Text>
      <Text style={styles.text} numberOfLines={3}>
        {message.text || t("chatOutline.noWords")}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create((theme) => ({
  bubble: {
    position: "absolute",
    top: 0,
    zIndex: 3,
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    borderRadius: theme.borderRadius.xl,
    ...theme.shadow.md,
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  text: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    lineHeight: theme.fontSize.base * 1.4,
  },
}));
