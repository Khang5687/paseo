import { useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { floatingChrome } from "@/components/ui/floating-control";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { SPACING } from "@/styles/theme";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import type { NearBottom } from "../near-bottom";
import type { OutlineMessage } from "./messages";
import type { ActivePromptSource } from "./model";
import { SCRUB_HANDLE_SIZE, scrubOffset } from "./scrub";
import { ScrubBubble } from "./scrub-bubble";
import { useCurrentMessage } from "./use-own-messages";
import { useScrub } from "./use-scrub";

// The handle's middle is over the middle of the arrow to the end.
const RIGHT = SPACING[3.5];
const FADE_MS = 150;

/** The phone's way through a long chat: a tap opens the list, a drag runs through the messages. */
export function OutlineHandle({
  messages,
  reading,
  nearBottom,
  top,
  travel,
  paneWidth,
  topInset,
  visible,
  onHold,
  onOpen,
  onPick,
}: {
  messages: readonly OutlineMessage[];
  reading: ActivePromptSource;
  nearBottom: NearBottom;
  /** Where the handle is at the first message, and how far it goes to the last one. */
  top: number;
  travel: number;
  paneWidth: number;
  topInset: number;
  visible: boolean;
  onHold: (held: boolean) => void;
  onOpen: () => void;
  onPick: (seq: number) => void;
}) {
  const { t } = useTranslation();
  const reducedMotion = useReducedMotion();
  const current = useCurrentMessage(messages, reading, nearBottom);
  const { gesture, pick, position, track, isDragPress } = useScrub({
    messages,
    current,
    travel,
    inward: -1,
    onHold,
    onPick,
  });
  const opacity = useSharedValue(0);
  useEffect(() => {
    const next = visible ? 1 : 0;
    opacity.value = reducedMotion ? next : withTiming(next, { duration: FADE_MS });
  }, [opacity, reducedMotion, visible]);
  const place = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: scrubOffset(position.value, track.value) }],
  }));
  const open = useCallback(() => {
    if (!isDragPress()) onOpen();
  }, [isDragPress, onOpen]);
  const isHeld = pick !== null;
  const handleStyle = useMemo(() => [styles.handle, isHeld && styles.handleHeld], [isHeld]);

  return (
    <>
      <GestureDetector gesture={gesture}>
        <Animated.View
          collapsable={false}
          pointerEvents={visible ? "auto" : "none"}
          style={[styles.place, inlineUnistylesStyle({ top }), place]}
        >
          <PressHighlight
            onPress={open}
            accessibilityRole="button"
            accessibilityLabel={t("chatOutline.title")}
            accessibilityHint={t("chatOutline.handleHint")}
            style={handleStyle}
            highlightStyle={styles.handleHeld}
            testID="chat-outline-handle"
          >
            <View style={styles.shortLine} />
            <View style={styles.longLine} />
            <View style={styles.shortLine} />
          </PressHighlight>
        </Animated.View>
      </GestureDetector>
      {pick ? (
        <ScrubBubble
          pick={pick}
          position={position}
          track={track}
          trackTop={top + SCRUB_HANDLE_SIZE / 2}
          side="right"
          sideInset={RIGHT + SCRUB_HANDLE_SIZE + SPACING[2]}
          paneWidth={paneWidth}
          topInset={topInset}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  place: {
    position: "absolute",
    right: RIGHT,
    zIndex: 3,
    width: SCRUB_HANDLE_SIZE,
    height: SCRUB_HANDLE_SIZE,
  },
  // The desktop's lines, small, with the long one for the message the reader is at.
  handle: {
    ...floatingChrome(theme),
    width: SCRUB_HANDLE_SIZE,
    height: SCRUB_HANDLE_SIZE,
    justifyContent: "center",
    paddingLeft: 13,
    gap: 4,
    overflow: "hidden",
    ...theme.shadow.sm,
  },
  handleHeld: {
    backgroundColor: theme.colors.surface3,
  },
  shortLine: {
    width: 10,
    height: 2,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.foregroundMuted,
  },
  longLine: {
    width: 16,
    height: 2,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.foreground,
  },
}));
