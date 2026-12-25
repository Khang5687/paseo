import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Keyboard, Text, View, type LayoutChangeEvent } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Undo from "lucide-react-native/icons/undo-2";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { FLOATING_CONTROL_SIZE, floatingChrome } from "@/components/ui/floating-control";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative } from "@/constants/platform";
import { hasTouchPrimaryPointer } from "@/hooks/pointer-capabilities";
import { resolveContentMaxWidth, useSettings } from "@/hooks/use-settings";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useHostFeature } from "@/runtime/host-features";
import { SPACING, type Theme } from "@/styles/theme";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import type { StreamItem } from "@/types/stream";
import { openChatFind } from "../chat-find/request";
import { useIsNearBottom, type NearBottom } from "../near-bottom";
import type { StreamViewportHandle } from "../strategy";
import { useStreamTopOverlayInset } from "../top-overlay";
import { CHAT_OUTLINE_GUTTER_INSET, CHAT_OUTLINE_MIN_PANEL_WIDTH } from "./geometry";
import { OutlineHandle } from "./handle";
import { OutlineLines } from "./lines";
import { MessageList } from "./message-list";
import { findCurrentMessage } from "./messages";
import type { ActivePromptSource } from "./model";
import { subscribeOwnMessagesRequests, takeOwnMessagesRequest } from "./request";
import { placeScrubTrack } from "./scrub";
import { useAwake } from "./use-awake";
import { useOwnMessages, type OwnMessages as Messages } from "./use-own-messages";

/** Fewer than this are found faster by scrolling. */
const MIN_MESSAGES_FOR_HANDLE = 5;
/** The arrow to the end, and the space over it. */
const ARROW_CLEARANCE = FLOATING_CONTROL_SIZE + SPACING[2];
/** A jump can touch the end for a moment while its rows get their height. */
const AT_END_MS = 600;

const ThemedUndo = withUnistyles(Undo);
const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });

export interface OwnMessagesProps {
  serverId: string;
  agentId: string;
  epoch: string | null;
  rewindSeq: number | null;
  tail: readonly StreamItem[];
  getHead: () => readonly StreamItem[];
  hasBothEnds: boolean;
  /** Which row the reader is at, as its place in the chat's history. */
  reading: ActivePromptSource;
  nearBottom: NearBottom;
  viewportRef: RefObject<StreamViewportHandle | null>;
  /** The desktop's lines are on screen, so only the list is needed here. */
  hasRail: boolean;
  /** Where the arrow to the end is. */
  bottomOffset: number;
  onJump: (seq: number) => void;
  /** Gives up a jump whose message is still loading. */
  onCancelJump: () => void;
}

/**
 * "Your messages" for touch: a way to see what the reader said in a long chat and to go there. A
 * phone gets a handle that shows while the chat moves. A pane with an empty margin gets the
 * desktop's lines. The chat menu opens the same list everywhere.
 */
export const OwnMessages = memo(function OwnMessages(props: OwnMessagesProps) {
  const isSupported = useHostFeature(props.serverId, "agentTimelinePromptIndex");
  // Another chat in the same pane starts anew, without the last one's list or way back.
  return isSupported ? (
    <SupportedOwnMessages key={`${props.serverId}:${props.agentId}`} {...props} />
  ) : null;
});

function useOutlineLayout(input: { hasRail: boolean; bottomOffset: number }) {
  const { hasRail, bottomOffset } = input;
  const isEnabled = useSettings((settings) => settings.chatOutlineEnabled);
  const contentMaxWidth = useSettings(resolveContentMaxWidth);
  const isCompact = useIsCompactFormFactor();
  const topInset = useStreamTopOverlayInset();
  const [pane, setPane] = useState({ width: 0, height: 0 });
  const measure = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    // A hidden tab measures as nothing. Its last size is still right.
    if (width <= 0 || height <= 0) return;
    setPane((last) => (last.width === width && last.height === height ? last : { width, height }));
  }, []);
  const margin = contentMaxWidth === undefined ? 0 : (pane.width - contentMaxWidth) / 2;
  const hasLines =
    isEnabled &&
    isNative &&
    pane.width >= CHAT_OUTLINE_MIN_PANEL_WIDTH &&
    margin >= CHAT_OUTLINE_GUTTER_INSET;
  const usesHandle = isEnabled && !hasRail && !hasLines && (isCompact || hasTouchPrimaryPointer());
  const track = useMemo(
    () =>
      usesHandle
        ? placeScrubTrack({
            height: pane.height,
            topInset: topInset + SPACING[2],
            bottomInset: bottomOffset + ARROW_CLEARANCE,
          })
        : null,
    [bottomOffset, pane.height, topInset, usesHandle],
  );
  return { pane, measure, topInset, hasLines, track, isCompact };
}

function SupportedOwnMessages({
  serverId,
  agentId,
  epoch,
  rewindSeq,
  tail,
  getHead,
  hasBothEnds,
  reading,
  nearBottom,
  viewportRef,
  hasRail,
  bottomOffset,
  onJump,
  onCancelJump,
}: OwnMessagesProps) {
  const isActive = useRetainedPanelActive();
  const { pane, measure, topInset, hasLines, track, isCompact } = useOutlineLayout({
    hasRail,
    bottomOffset,
  });
  const [isListOpen, setIsListOpen] = useState(false);
  // The rows stay while the sheet slides away.
  const [isListMounted, setIsListMounted] = useState(false);
  const { phase, hold } = useAwake({ enabled: isActive && track !== null, reading, nearBottom });

  let wanted: "no" | "quiet" | "now" = "no";
  if (isListMounted || phase !== "asleep") wanted = "now";
  else if (hasLines && isActive) wanted = "quiet";
  const messages = useOwnMessages({
    serverId,
    agentId,
    epoch,
    rewindSeq,
    tail,
    getHead,
    hasBothEnds,
    wanted,
  });

  const openList = useCallback(() => {
    Keyboard.dismiss();
    setIsListMounted(true);
    setIsListOpen(true);
  }, []);
  const closeList = useCallback(() => setIsListOpen(false), []);
  const unmountList = useCallback(() => setIsListMounted(false), []);
  useEffect(() => {
    if (!isActive) return;
    const take = () => {
      if (takeOwnMessagesRequest({ serverId, agentId })) openList();
    };
    take();
    return subscribeOwnMessagesRequests(take);
  }, [agentId, isActive, openList, serverId]);

  const { hasBack, remember, goBack } = useWayBack({
    messages,
    reading,
    nearBottom,
    viewportRef,
    onJump,
    onCancelJump,
  });
  const jump = useCallback(
    (seq: number) => {
      setIsListOpen(false);
      remember();
      onJump(seq);
    },
    [onJump, remember],
  );
  const search = useCallback(() => {
    setIsListOpen(false);
    openChatFind({ serverId, agentId });
  }, [agentId, serverId]);

  return (
    <View
      style={styles.pane}
      pointerEvents="box-none"
      onLayout={measure}
      testID="chat-outline-pane"
    >
      {hasLines ? (
        <OutlineLines
          isActive={isActive}
          messages={messages}
          reading={reading}
          nearBottom={nearBottom}
          paneWidth={pane.width}
          paneHeight={pane.height}
          topInset={topInset}
          onPick={jump}
          onSearch={search}
        />
      ) : null}
      {track && phase !== "asleep" && messages.own.length >= MIN_MESSAGES_FOR_HANDLE ? (
        <OutlineHandle
          messages={messages.own}
          reading={reading}
          nearBottom={nearBottom}
          top={track.top}
          travel={track.travel}
          paneWidth={pane.width}
          topInset={topInset}
          visible={phase === "awake"}
          onHold={hold}
          onOpen={openList}
          onPick={jump}
        />
      ) : null}
      {hasBack ? (
        <BackPill
          nearBottom={nearBottom}
          isCompact={isCompact}
          bottomOffset={bottomOffset}
          onPress={goBack}
        />
      ) : null}
      {isListMounted ? (
        <ListSheet
          visible={isListOpen}
          messages={messages}
          reading={reading}
          nearBottom={nearBottom}
          onClose={closeList}
          onDismiss={unmountList}
          onPick={jump}
          onSearch={search}
        />
      ) : null}
    </View>
  );
}

/**
 * The way back after a jump. From the end of the chat that is the arrow, which shows by then. From
 * anywhere else the first place is kept through a run of jumps, until it is used or the reader
 * reaches the end.
 */
function useWayBack(input: {
  messages: Messages;
  reading: ActivePromptSource;
  nearBottom: NearBottom;
  viewportRef: RefObject<StreamViewportHandle | null>;
  onJump: (seq: number) => void;
  onCancelJump: () => void;
}) {
  const { messages, reading, nearBottom, viewportRef, onJump, onCancelJump } = input;
  const [hasBack, setHasBack] = useState(false);
  const goRef = useRef<(() => void) | null>(null);
  const forget = useCallback(() => {
    goRef.current = null;
    setHasBack(false);
  }, []);
  useEffect(() => {
    if (!hasBack) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = nearBottom.subscribe(() => {
      clearTimeout(timer);
      if (nearBottom.get()) timer = setTimeout(forget, AT_END_MS);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [forget, hasBack, nearBottom]);

  const remember = useStableEvent(() => {
    if (goRef.current || nearBottom.get()) return;
    const returnToPlace = viewportRef.current?.rememberPlace?.() ?? null;
    const seq = messages.all[findCurrentMessage(messages.all, reading.getActiveSeq())]?.seq;
    if (!returnToPlace && seq === undefined) return;
    goRef.current = () => {
      if (!returnToPlace?.() && seq !== undefined) onJump(seq);
    };
    setHasBack(true);
  });
  const goBack = useCallback(() => {
    const go = goRef.current;
    forget();
    onCancelJump();
    go?.();
  }, [forget, onCancelJump]);
  return { hasBack, remember, goBack };
}

function BackPill({
  nearBottom,
  isCompact,
  bottomOffset,
  onPress,
}: {
  nearBottom: NearBottom;
  isCompact: boolean;
  bottomOffset: number;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  if (useIsNearBottom(nearBottom)) return null;
  return (
    <View
      pointerEvents="box-none"
      style={[
        isCompact ? styles.backCorner : styles.backCenter,
        inlineUnistylesStyle({ bottom: bottomOffset - (isCompact ? 2 : 0) }),
      ]}
    >
      <PressHighlight
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={t("chatOutline.backLabel")}
        style={styles.back}
        highlightStyle={styles.backPressed}
        testID="chat-outline-back"
      >
        <ThemedUndo size={18} uniProps={foregroundColorMapping} />
        <Text style={styles.backText} numberOfLines={1}>
          {t("chatOutline.back")}
        </Text>
      </PressHighlight>
    </View>
  );
}

function ListSheet({
  visible,
  messages,
  reading,
  nearBottom,
  onClose,
  onDismiss,
  onPick,
  onSearch,
}: {
  visible: boolean;
  messages: Messages;
  reading: ActivePromptSource;
  nearBottom: NearBottom;
  onClose: () => void;
  onDismiss: () => void;
  onPick: (seq: number) => void;
  onSearch: () => void;
}) {
  const { t } = useTranslation();
  const header = useMemo(() => ({ title: t("chatOutline.title") }), [t]);
  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      onDismiss={onDismiss}
      bodyMovesSheet={false}
      desktopHeight="80%"
      scrollable={false}
      contentStyle={styles.sheet}
      testID="chat-outline-sheet"
    >
      <MessageList
        messages={messages}
        reading={reading}
        nearBottom={nearBottom}
        onPick={onPick}
        onSearch={onSearch}
      />
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  pane: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  // Rows go from side to side, so the sheet's own inset is taken off here.
  sheet: {
    paddingHorizontal: 0,
    paddingTop: 0,
    paddingBottom: 0,
    gap: 0,
  },
  backCorner: {
    position: "absolute",
    right: theme.spacing[4] + 40 + theme.spacing[3],
  },
  // Beside the arrow, which is in the middle there.
  backCenter: {
    position: "absolute",
    left: "50%",
    marginLeft: FLOATING_CONTROL_SIZE / 2 + SPACING[3],
  },
  back: {
    ...floatingChrome(theme),
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
    overflow: "hidden",
    ...theme.shadow.sm,
  },
  backPressed: {
    backgroundColor: theme.colors.surface3,
  },
  backText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
}));
