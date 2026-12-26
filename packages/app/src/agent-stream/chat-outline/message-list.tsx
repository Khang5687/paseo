import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Text,
  useWindowDimensions,
  View,
  type FlatList as ReactNativeFlatList,
  type LayoutChangeEvent,
  type ListRenderItemInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Search from "lucide-react-native/icons/search";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { FlatList } from "@/components/ui/scroll-view";
import { isNative, isWeb } from "@/constants/platform";
import type { Theme } from "@/styles/theme";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { formatTimeOfDay, localCalendarDaysBetween } from "@/utils/time";
import type { NearBottom } from "../near-bottom";
import { findCurrentMessage, resolveListOffset, type OutlineMessage } from "./messages";
import type { ActivePromptSource } from "./model";
import { useCurrentMessage, type OwnMessages } from "./use-own-messages";

const ThemedSearch = withUnistyles(Search);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const MIN_ROW_HEIGHT = 56;
const ROW_PADDING = 8;
const MAX_PLACE_FRAMES = 20;

/** Rows hold two lines of the reader's own text size, and all have one height. */
function useRowHeight(): number {
  const { fontScale } = useWindowDimensions();
  const twoLines = 2 * styles.text.lineHeight * fontScale;
  return Math.max(MIN_ROW_HEIGHT, Math.ceil(twoLines + 2 * ROW_PADDING));
}

function formatWhen(at: number): string {
  const date = new Date(at);
  if (localCalendarDaysBetween(date, new Date()) === 0) return formatTimeOfDay(date);
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** The reader's own messages with the newest at the bottom, opened at the one they are reading. */
export function MessageList({
  messages,
  reading,
  nearBottom,
  pointedSeq = null,
  onPick,
  onSearch,
}: {
  messages: OwnMessages;
  reading: ActivePromptSource;
  nearBottom: NearBottom;
  /** The message a pointer on the lines beside the list is over. */
  pointedSeq?: number | null;
  onPick: (seq: number) => void;
  onSearch: () => void;
}) {
  const { t } = useTranslation();
  const [showsScripts, setShowsScripts] = useState(false);
  const rows = showsScripts ? messages.all : messages.own;
  const current = useCurrentMessage(rows, reading, nearBottom);
  const scriptCount = messages.all.length - messages.own.length;
  const toggleScripts = useCallback(() => setShowsScripts((shown) => !shown), []);
  const scriptsState = useMemo(() => ({ checked: showsScripts }), [showsScripts]);
  const scriptsStyle = useMemo(
    () => [styles.scripts, showsScripts && styles.scriptsOn],
    [showsScripts],
  );

  return (
    <View style={styles.container}>
      <View style={styles.toolbar}>
        <PressHighlight
          onPress={onSearch}
          accessibilityRole="button"
          style={styles.search}
          highlightStyle={styles.pressed}
          testID="chat-outline-search"
        >
          <ThemedSearch size={16} uniProps={mutedColorMapping} />
          <Text style={styles.searchText} numberOfLines={1}>
            {t("chatMenu.find")}
          </Text>
        </PressHighlight>
        {scriptCount > 0 ? (
          <PressHighlight
            onPress={toggleScripts}
            accessibilityRole="switch"
            accessibilityState={scriptsState}
            aria-checked={showsScripts}
            style={scriptsStyle}
            highlightStyle={styles.pressed}
            testID="chat-outline-scripts"
          >
            <Text style={showsScripts ? styles.scriptsTextOn : styles.scriptsText}>
              {t("chatOutline.scripts", { number: scriptCount })}
            </Text>
          </PressHighlight>
        ) : null}
      </View>
      <ListStatus messages={messages} total={rows.length} />
      <Rows rows={rows} current={current} pointedSeq={pointedSeq} onPick={onPick} />
    </View>
  );
}

/** Always one line, so the rows stay where they are when the rest of the chat arrives. */
function ListStatus({ messages, total }: { messages: OwnMessages; total: number }) {
  const { t } = useTranslation();
  let text = t("chatOutline.loading");
  if (messages.status === "failed") text = t("chatOutline.failed");
  else if (messages.status === "ready")
    text = total > 0 ? t("chatOutline.total", { total }) : t("chatOutline.empty");
  return (
    <View style={styles.status}>
      <Text style={styles.statusText} numberOfLines={1} accessibilityLiveRegion="polite">
        {text}
      </Text>
      {messages.status === "failed" ? (
        <Button
          variant="ghost"
          size="sm"
          onPress={messages.retry}
          testID="chat-outline-retry"
          style={styles.retry}
        >
          {t("paneFind.retry")}
        </Button>
      ) : null}
    </View>
  );
}

function Rows({
  rows,
  current,
  pointedSeq,
  onPick,
}: {
  rows: OutlineMessage[];
  current: number;
  pointedSeq: number | null;
  onPick: (seq: number) => void;
}) {
  const rowHeight = useRowHeight();
  const [height, setHeight] = useState(0);
  const measure = useCallback(
    (event: LayoutChangeEvent) => setHeight(Math.floor(event.nativeEvent.layout.height)),
    [],
  );
  return (
    <View style={styles.rows} onLayout={measure}>
      {height > 0 ? (
        <PlacedRows
          rows={rows}
          current={current}
          pointedSeq={pointedSeq}
          rowHeight={rowHeight}
          height={height}
          onPick={onPick}
        />
      ) : null}
    </View>
  );
}

/** Knows its height before it mounts, so it opens in place instead of scrolling there. */
function PlacedRows({
  rows,
  current,
  pointedSeq,
  rowHeight,
  height,
  onPick,
}: {
  rows: OutlineMessage[];
  current: number;
  pointedSeq: number | null;
  rowHeight: number;
  height: number;
  onPick: (seq: number) => void;
}) {
  const listRef = useRef<ReactNativeFlatList<OutlineMessage>>(null);
  const centered = (index: number) =>
    resolveListOffset({ index, count: rows.length, rowHeight, height });
  // Rounded up to a whole row, so that at the end the last row is whole.
  const [firstRow] = useState(() => {
    const index = pointedSeq === null ? current : findCurrentMessage(rows, pointedSeq);
    return Math.ceil(centered(index) / rowHeight);
  });
  const firstOffset = Math.min(firstRow * rowHeight, Math.max(0, rows.length * rowHeight - height));
  // Where the list was last put. Once the reader has moved it, new rows leave it alone.
  const placedRef = useRef(firstOffset);
  const offsetRef = useRef(firstOffset);
  const shownRowsRef = useRef<OutlineMessage[] | null>(null);
  // A native list cannot scroll to rows it has not laid out. The place waits for its new size.
  const waitingRef = useRef(false);
  const waitFrameRef = useRef(0);
  useEffect(() => () => cancelAnimationFrame(waitFrameRef.current), []);
  // On the web a list that still has a first row draws nothing new at its very top, and scrolls to
  // that row once it hears its size, also after it was put somewhere else.
  const [isPlaced, setIsPlaced] = useState(false);

  const place = (offset: number, hasNewSize: boolean) => {
    placedRef.current = offset;
    offsetRef.current = offset;
    waitingRef.current = hasNewSize && isNative;
    if (isWeb) setIsPlaced(true);
    listRef.current?.scrollToOffset({ offset, animated: false });
  };
  // The new size is told before the native view has it, so the scroll is repeated until it lands.
  const placeAgain = useCallback(() => {
    let triesLeft = MAX_PLACE_FRAMES;
    const tryAgain = () => {
      if (!waitingRef.current) return;
      triesLeft -= 1;
      if (triesLeft <= 0) waitingRef.current = false;
      listRef.current?.scrollToOffset({ offset: offsetRef.current, animated: false });
      waitFrameRef.current = requestAnimationFrame(tryAgain);
    };
    cancelAnimationFrame(waitFrameRef.current);
    tryAgain();
  }, []);
  const stopWaiting = useCallback(() => {
    waitingRef.current = false;
  }, []);

  // Earlier messages join above the ones on screen, and scripts between them.
  useLayoutEffect(() => {
    const shown = shownRowsRef.current;
    shownRowsRef.current = rows;
    // The list mounts in its place.
    if (shown === null) return;
    const hasNewSize = shown.length !== rows.length;
    const hasMoved = Math.abs(offsetRef.current - placedRef.current) > rowHeight / 2;
    if (!hasMoved || shown.length === 0) {
      place(centered(current), hasNewSize);
      return;
    }
    if (shown === rows) return;
    const top = Math.max(0, Math.min(shown.length - 1, Math.floor(offsetRef.current / rowHeight)));
    const next = findCurrentMessage(rows, shown[top].seq);
    const rest = offsetRef.current - top * rowHeight;
    const wasMovedBy = offsetRef.current - placedRef.current;
    place(Math.max(0, next * rowHeight + rest), hasNewSize);
    placedRef.current = offsetRef.current - wasMovedBy;
    // The place follows the rows. The reader moving through the chat does not move the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, rowHeight, height]);

  const pointedRef = useRef(pointedSeq);
  useLayoutEffect(() => {
    if (pointedSeq === pointedRef.current) return;
    pointedRef.current = pointedSeq;
    if (pointedSeq === null) return;
    const index = findCurrentMessage(rows, pointedSeq);
    if (index >= 0) place(centered(index), false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pointedSeq]);

  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (isWeb) setIsPlaced(true);
    const offset = event.nativeEvent.contentOffset.y;
    if (waitingRef.current && Math.abs(offset - offsetRef.current) > 1) return;
    waitingRef.current = false;
    offsetRef.current = offset;
  }, []);
  const getItemLayout = useCallback(
    (_rows: ArrayLike<OutlineMessage> | null | undefined, index: number) => ({
      length: rowHeight,
      offset: rowHeight * index,
      index,
    }),
    [rowHeight],
  );
  const markedSeq = rows[current]?.seq ?? null;
  const marks = useMemo(() => ({ markedSeq, pointedSeq }), [markedSeq, pointedSeq]);
  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<OutlineMessage>) => (
      <MessageRow
        message={item}
        height={rowHeight}
        isCurrent={item.seq === marks.markedSeq}
        isPointed={item.seq === marks.pointedSeq}
        onPick={onPick}
      />
    ),
    [marks, onPick, rowHeight],
  );
  return (
    <FlatList
      ref={listRef}
      data={rows}
      extraData={marks}
      renderItem={renderItem}
      keyExtractor={keyOf}
      getItemLayout={getItemLayout}
      initialScrollIndex={rows.length > 0 && !isPlaced ? firstRow : undefined}
      initialNumToRender={Math.ceil(height / rowHeight) + 1}
      windowSize={5}
      onScroll={handleScroll}
      onScrollBeginDrag={stopWaiting}
      onContentSizeChange={placeAgain}
      scrollEventThrottle={64}
      keyboardShouldPersistTaps="handled"
      style={styles.list}
      testID="chat-outline-messages"
    />
  );
}

function keyOf(message: OutlineMessage): string {
  return String(message.seq);
}

const MessageRow = memo(function MessageRow({
  message,
  height,
  isCurrent,
  isPointed,
  onPick,
}: {
  message: OutlineMessage;
  height: number;
  isCurrent: boolean;
  isPointed: boolean;
  onPick: (seq: number) => void;
}) {
  const { t } = useTranslation();
  const pick = useCallback(() => onPick(message.seq), [message.seq, onPick]);
  const text = message.text || t("chatOutline.noWords");
  const when = formatWhen(message.at);
  const state = useMemo(() => (isWeb ? undefined : { selected: isCurrent }), [isCurrent]);
  const rowStyle = useMemo(
    () => [
      styles.row,
      inlineUnistylesStyle({ height }),
      (isCurrent || isPointed) && styles.rowMarked,
    ],
    [height, isCurrent, isPointed],
  );
  const label =
    message.number === null
      ? `${text}, ${when}`
      : `${t("chatOutline.number", { number: message.number })}, ${text}, ${when}`;
  return (
    <PressHighlight
      onPress={pick}
      accessibilityRole="button"
      accessibilityState={state}
      aria-current={isWeb && isCurrent ? "true" : undefined}
      accessibilityLabel={label}
      style={rowStyle}
      highlightStyle={styles.pressed}
      testID={`chat-outline-message-${message.seq}`}
    >
      <View style={isCurrent ? styles.currentLine : styles.line} />
      <Text style={message.fromScript ? styles.scriptText : styles.text} numberOfLines={2}>
        {text}
      </Text>
      <View style={styles.side}>
        <Text style={styles.sideText}>{when}</Text>
        <Text style={styles.sideText}>{message.number ?? ""}</Text>
      </View>
    </PressHighlight>
  );
});

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minHeight: 0,
  },
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[2],
  },
  search: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 160,
    minWidth: 160,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
    overflow: "hidden",
  },
  searchText: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  scripts: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    overflow: "hidden",
  },
  scriptsOn: {
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.surface2,
  },
  scriptsText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  scriptsTextOn: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  pressed: {
    backgroundColor: theme.colors.surface3,
  },
  status: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  statusText: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  retry: {
    marginLeft: "auto",
  },
  rows: {
    flex: 1,
    minHeight: 0,
  },
  list: {
    flex: 1,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    // With the 3 pt line, the words start where the search row does.
    gap: theme.spacing[4] - 3,
    paddingRight: theme.spacing[4],
    overflow: "hidden",
  },
  rowMarked: {
    backgroundColor: theme.colors.surface2,
  },
  line: {
    width: 3,
  },
  currentLine: {
    width: 3,
    height: 28,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
  },
  text: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    lineHeight: Math.round(theme.fontSize.base * 1.4),
  },
  scriptText: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    lineHeight: Math.round(theme.fontSize.base * 1.4),
  },
  side: {
    alignItems: "flex-end",
    gap: theme.spacing[0.5],
  },
  sideText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
}));
