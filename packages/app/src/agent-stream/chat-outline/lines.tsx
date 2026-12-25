import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
// oxlint-disable-next-line paseo/no-raw-pressable -- The lines and the space behind the list draw no fill of their own.
import { Pressable, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { StyleSheet } from "react-native-unistyles";
import { useAndroidBackPress } from "@/components/ui/isolated-bottom-sheet-modal/back-press";
import { SPACING } from "@/styles/theme";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import type { NearBottom } from "../near-bottom";
import {
  CHAT_OUTLINE_GUTTER_INSET,
  CHAT_OUTLINE_LIST_WIDTH,
  CHAT_OUTLINE_MAX_TICKS,
} from "./geometry";
import type { OutlineMessage } from "./messages";
import { MessageList } from "./message-list";
import { resolveActiveChatOutlineTick, type ActivePromptSource } from "./model";
import { ScrubBubble } from "./scrub-bubble";
import { useCurrentMessage, type OwnMessages } from "./use-own-messages";
import { useScrub } from "./use-scrub";

/** Taller than the desktop's, so a finger can tell a few lines apart. */
const SLOT = 12;
/** A trackpad crosses the gap between the lines and the list without closing it. */
const CLOSE_MS = 160;
const PANEL_MAX_HEIGHT = 560;

type Panel = { opened: "press" } | { opened: "pointer"; seq: number } | null;

/**
 * The desktop's lines for a wide touch pane: in the empty margin left of the text, one line per
 * message or per range of them. A press opens the list beside them, a drag runs through the
 * messages, and a trackpad opens the list by pointing.
 */
export function OutlineLines({
  isActive,
  messages,
  reading,
  nearBottom,
  paneWidth,
  paneHeight,
  topInset,
  onPick,
  onSearch,
}: {
  isActive: boolean;
  messages: OwnMessages;
  reading: ActivePromptSource;
  nearBottom: NearBottom;
  paneWidth: number;
  paneHeight: number;
  topInset: number;
  onPick: (seq: number) => void;
  onSearch: () => void;
}) {
  const { t } = useTranslation();
  const { own } = messages;
  const lineCount = Math.min(own.length, CHAT_OUTLINE_MAX_TICKS);
  const travel = lineCount * SLOT;
  const top = topInset + Math.max(0, (paneHeight - topInset - travel) / 2);
  const current = useCurrentMessage(own, reading, nearBottom);
  const [panel, setPanel] = useState<Panel>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const stay = useCallback(() => clearTimeout(closeTimerRef.current), []);
  useEffect(() => stay, [stay]);
  const close = useCallback(() => {
    stay();
    setPanel(null);
  }, [stay]);
  const leave = useCallback(() => {
    stay();
    closeTimerRef.current = setTimeout(
      () => setPanel((shown) => (shown?.opened === "pointer" ? null : shown)),
      CLOSE_MS,
    );
  }, [stay]);
  const pick = useCallback(
    (seq: number) => {
      close();
      onPick(seq);
    },
    [close, onPick],
  );
  const search = useCallback(() => {
    close();
    onSearch();
  }, [close, onSearch]);
  // A hidden tab stays mounted, and must not answer Android's Back.
  useEffect(() => {
    if (!isActive) close();
  }, [close, isActive]);
  useAndroidBackPress(panel !== null, close);

  const {
    gesture: drag,
    pick: dragged,
    position,
    track,
    isDragPress,
  } = useScrub({
    messages: own,
    current,
    travel,
    inward: 1,
    fromFinger: true,
    onStart: close,
    onPick,
  });
  const hover = useMemo(() => {
    const point = (y: number) => {
      const index = Math.floor((y / travel) * own.length);
      const message = own[Math.max(0, Math.min(own.length - 1, index))];
      if (!message) return;
      stay();
      setPanel((shown) =>
        shown?.opened === "press" || (shown?.opened === "pointer" && shown.seq === message.seq)
          ? shown
          : { opened: "pointer", seq: message.seq },
      );
    };
    return Gesture.Hover()
      .runOnJS(true)
      .onStart((event) => point(event.y))
      .onUpdate((event) => point(event.y))
      .onFinalize(leave);
  }, [leave, own, stay, travel]);
  const gesture = useMemo(() => Gesture.Simultaneous(hover, drag), [drag, hover]);
  const panelHover = useMemo(
    () => Gesture.Hover().runOnJS(true).onStart(stay).onFinalize(leave),
    [leave, stay],
  );
  const press = useCallback(() => {
    if (isDragPress()) return;
    // A click where a trackpad points goes there. A tap opens the list.
    if (panel?.opened === "pointer") pick(panel.seq);
    else setPanel({ opened: "press" });
  }, [isDragPress, panel, pick]);

  const marked = resolveActiveChatOutlineTick(dragged?.index ?? current, own.length, lineCount);
  const panelHeight = Math.min(PANEL_MAX_HEIGHT, paneHeight - topInset - 2 * SPACING[4]);
  if (lineCount < 2 || travel > paneHeight - topInset) return null;
  return (
    <>
      {panel?.opened === "press" ? (
        <Pressable
          onPress={close}
          accessibilityRole="button"
          accessibilityLabel={t("common.actions.close")}
          style={styles.backdrop}
          testID="chat-outline-backdrop"
        />
      ) : null}
      <GestureDetector gesture={gesture}>
        <View
          collapsable={false}
          style={[styles.lines, inlineUnistylesStyle({ top, height: travel })]}
        >
          <Pressable
            onPress={press}
            accessibilityRole="button"
            accessibilityLabel={t("chatOutline.title")}
            accessibilityHint={t("chatOutline.handleHint")}
            style={styles.press}
            testID="chat-outline-lines"
          >
            <Ticks count={lineCount} marked={marked} messages={own} />
          </Pressable>
        </View>
      </GestureDetector>
      {panel ? (
        <GestureDetector gesture={panelHover}>
          <View
            collapsable={false}
            accessibilityViewIsModal={panel.opened === "press"}
            style={[
              styles.panel,
              inlineUnistylesStyle({
                top: topInset + (paneHeight - topInset - panelHeight) / 2,
                height: panelHeight,
                width: Math.min(CHAT_OUTLINE_LIST_WIDTH + SPACING[16], paneWidth / 2),
              }),
            ]}
            testID="chat-outline-panel"
          >
            <MessageList
              messages={messages}
              reading={reading}
              nearBottom={nearBottom}
              pointedSeq={panel.opened === "pointer" ? panel.seq : null}
              onPick={pick}
              onSearch={search}
            />
          </View>
        </GestureDetector>
      ) : null}
      {dragged ? (
        <ScrubBubble
          pick={dragged}
          position={position}
          track={track}
          trackTop={top}
          side="left"
          sideInset={CHAT_OUTLINE_GUTTER_INSET + SPACING[2]}
          paneWidth={paneWidth}
          topInset={topInset}
        />
      ) : null}
    </>
  );
}

function Ticks({
  count,
  marked,
  messages,
}: {
  count: number;
  marked: number | null;
  messages: readonly OutlineMessage[];
}) {
  return Array.from({ length: count }, (_, tick) => (
    <View key={messages[tick]?.seq ?? tick} style={styles.slot}>
      <View style={tick === marked ? styles.markedTick : styles.tick} />
    </View>
  ));
}

const styles = StyleSheet.create((theme) => ({
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 3,
  },
  // The whole empty margin takes the touch: the lines are thin.
  lines: {
    position: "absolute",
    left: 0,
    width: CHAT_OUTLINE_GUTTER_INSET,
    zIndex: 4,
  },
  press: {
    flex: 1,
    paddingLeft: theme.spacing[3],
  },
  slot: {
    height: SLOT,
    justifyContent: "center",
  },
  tick: {
    width: 14,
    height: 2,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.borderAccent,
  },
  markedTick: {
    width: 24,
    height: 2,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.foreground,
  },
  panel: {
    position: "absolute",
    left: CHAT_OUTLINE_GUTTER_INSET,
    zIndex: 4,
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    borderRadius: theme.borderRadius.xl,
    overflow: "hidden",
    ...theme.shadow.md,
  },
}));
