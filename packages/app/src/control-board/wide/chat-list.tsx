import { useCallback, useEffect, useRef, type ReactElement, type ReactNode } from "react";
import { Text, View, type LayoutChangeEvent, type ScrollView } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useIndicatorMotion } from "@/components/indicator-motion";
import { PressHighlight } from "@/components/ui/press-highlight";
import { afterTyping } from "../answer-typing";
import { BOARD } from "../board-colors";
import { LeftReplies } from "../left-replies";
import { Lamp, MinutesText, type LampTone } from "../parts";
import { setOlderOpen, useBoardPlace } from "../place-store";
import { Pulse } from "../pulse";
import { FLASH, SLOW_FLASH } from "../pulse-cycles";
import { plainReplyText, type ReadyChat } from "../ready";
import { useLastReply } from "../ready-view";
import type { BoardReply } from "../reply-store";
import { KeptScrollView } from "../view-parts";
import type { RowLine, WideTab } from "./model";
import { boardText } from "../text-size";

// The list on the left of the wide board (docs/control-board.md, "The wide board"): three lamps
// that switch it, and one row per chat.

const TAB_LENS = { need: "lensNeed", finished: "lensFinished", working: "lensWorking" } as const;

/** One lamp: how many chats, and its list while it is lit. */
export function TabLamp({
  tab,
  count,
  label,
  selected,
  flashing = false,
  onPress,
  testID,
}: {
  tab: WideTab;
  count: number;
  label: string;
  selected: boolean;
  /** A new ask came and he has not touched the board since. */
  flashing?: boolean;
  onPress: (tab: WideTab) => void;
  testID: string;
}): ReactElement {
  const resting = useIndicatorMotion() === "resting";
  const cycle = resting ? SLOW_FLASH : FLASH;
  const lit = selected || flashing;
  const handlePress = useCallback(() => onPress(tab), [onPress, tab]);
  return (
    <PressHighlight
      onPress={handlePress}
      accessibilityRole="tab"
      accessibilityLabel={`${label}: ${count}`}
      aria-selected={selected}
      style={styles.tab}
      highlightStyle={styles.tabPressed}
      testID={testID}
      dataSet={flashing ? FLASHING : undefined}
    >
      <Pulse cycle={flashing ? cycle : null} style={FILL}>
        <View style={[styles.lens, lit ? styles[TAB_LENS[tab]] : null]}>
          <Text style={[styles.tabCount, lit ? styles.tabLit : null]}>{count}</Text>
          <Text
            style={[styles.tabLabel, lit ? styles.tabLit : null]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {label}
          </Text>
        </View>
      </Pulse>
    </PressHighlight>
  );
}

export interface ListRow {
  key: string;
  workspaceId: string;
  title: string;
  /** "project · host". */
  place: string;
  since: number | null;
  line: RowLine;
  /** A chat that finished: its line is the start of its last reply. */
  finished?: ReadyChat;
  onPress: () => void;
}

const LINE_LAMP: Record<RowLine["tone"], LampTone> = {
  ask: "ask",
  done: "green",
  failed: "red",
  working: "green",
  todo: "amber",
};

const LINE_TEXT = {
  ask: "lineAsk",
  done: "lineDone",
  failed: "lineFailed",
  working: "lineDone",
  todo: "lineTodo",
} as const;

/** The first words of what a finished chat said last. */
function FinishedLine({ chat, text }: { chat: ReadyChat; text: string }): ReactElement {
  const reply = useLastReply(chat).data;
  const start = reply
    ? plainReplyText(reply)
        .split("\n")
        .find((line) => line.trim().length > 0)
    : undefined;
  return (
    <Text style={[styles.rowWords, styles.lineDone]} numberOfLines={1}>
      {start ?? text}
    </Text>
  );
}

function ChatRow({
  row,
  selected,
  onLayout,
}: {
  row: ListRow;
  selected: boolean;
  onLayout: (key: string, event: LayoutChangeEvent) => void;
}): ReactElement {
  const { key, line, onPress } = row;
  const handlePress = useCallback(() => afterTyping(onPress), [onPress]);
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => onLayout(key, event),
    [key, onLayout],
  );
  return (
    <PressHighlight
      onPress={handlePress}
      onLayout={handleLayout}
      accessibilityRole="button"
      accessibilityLabel={[row.title, row.place, line.text].filter(Boolean).join(", ")}
      aria-selected={selected}
      style={[styles.row, selected ? styles.rowSelected : null]}
      highlightStyle={styles.rowPressed}
      testID={`board-next-${row.workspaceId}`}
    >
      <View style={styles.rowTop}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {row.title}
        </Text>
        {row.since === null ? null : <MinutesText since={row.since} style={styles.rowTime} />}
      </View>
      {row.place ? (
        <Text style={styles.rowPlace} numberOfLines={1}>
          {row.place}
        </Text>
      ) : null}
      <View style={styles.rowLine}>
        <Lamp on tone={LINE_LAMP[line.tone]} small />
        {row.finished ? (
          <FinishedLine chat={row.finished} text={line.text} />
        ) : (
          <Text style={[styles.rowWords, styles[LINE_TEXT[line.tone]]]} numberOfLines={1}>
            {line.text}
          </Text>
        )}
      </View>
    </PressHighlight>
  );
}

const ROW_GAP = 6;

/** Keeps the picked chat's row in sight when something else than the row picked it. */
function useRowInView(area: string, selectedKey: string | null) {
  const scrollRef = useRef<ScrollView>(null);
  const rows = useRef(new Map<string, { y: number; height: number }>());
  const height = useRef(0);
  const wanted = useRef<string | null>(null);
  const show = useCallback(() => {
    const row = wanted.current ? rows.current.get(wanted.current) : undefined;
    if (!row || height.current === 0) return;
    wanted.current = null;
    const top = useBoardPlace.getState().scroll[area] ?? 0;
    const under = row.y + row.height + ROW_GAP - height.current;
    if (row.y < top) scrollRef.current?.scrollTo({ y: Math.max(0, row.y - ROW_GAP) });
    else if (under > top) scrollRef.current?.scrollTo({ y: under });
  }, [area]);
  useEffect(() => {
    wanted.current = selectedKey;
    show();
  }, [selectedKey, show]);
  const onRowLayout = useCallback(
    (key: string, event: LayoutChangeEvent) => {
      const { y, height: rowHeight } = event.nativeEvent.layout;
      rows.current.set(key, { y, height: rowHeight });
      if (key === wanted.current) show();
    },
    [show],
  );
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      height.current = event.nativeEvent.layout.height;
      show();
    },
    [show],
  );
  return { scrollRef, onRowLayout, onLayout };
}

/** Mount it with a key per tab: each list keeps its own place. */
export function ChatList({
  tab,
  rows,
  todoRows,
  olderRows,
  selectedKey,
  empty,
  leftReplies,
}: {
  tab: WideTab;
  rows: readonly ListRow[];
  /** Chats that wait on nothing and have something for him to do. */
  todoRows: readonly ListRow[];
  /** Chats with old asks only, folded at the end. */
  olderRows: readonly ListRow[];
  selectedKey: string | null;
  /** Said when there are no rows; null says nothing. */
  empty: string | null;
  /** Over the rows of every list. */
  leftReplies: readonly BoardReply[];
}): ReactElement {
  const { t } = useTranslation();
  const area = `wide:${tab}`;
  const olderOpen = useBoardPlace((state) => state.olderOpen);
  const toggleOlder = useCallback(() => setOlderOpen(!olderOpen), [olderOpen]);
  const { scrollRef, onRowLayout, onLayout } = useRowInView(area, selectedKey);
  const draw = (list: readonly ListRow[]): ReactNode =>
    list.map((row) => (
      <ChatRow key={row.key} row={row} selected={row.key === selectedKey} onLayout={onRowLayout} />
    ));
  return (
    <KeptScrollView
      area={area}
      scrollRef={scrollRef}
      style={styles.list}
      contentStyle={styles.rows}
      onLayout={onLayout}
    >
      <LeftReplies replies={leftReplies} />
      {draw(rows)}
      {rows.length === 0 && empty !== null ? <Text style={styles.empty}>{empty}</Text> : null}
      {todoRows.length > 0 ? (
        <Text style={styles.group}>{`${t("board.toDo")} · ${todoRows.length}`}</Text>
      ) : null}
      {draw(todoRows)}
      {olderRows.length > 0 ? (
        <PressHighlight
          onPress={toggleOlder}
          accessibilityRole="button"
          aria-expanded={olderOpen}
          style={styles.older}
          highlightStyle={styles.olderPressed}
          testID="board-old-todos"
        >
          <Text style={[styles.olderArrow, olderOpen ? styles.olderArrowOpen : null]}>›</Text>
          <Text style={styles.olderText}>
            {t("needsYou.todos.older", { total: olderRows.length })}
          </Text>
        </PressHighlight>
      ) : null}
      {olderOpen ? draw(olderRows) : null}
    </KeptScrollView>
  );
}

const FLASHING = { flashing: "true" };
const FILL = { flex: 1 };

const styles = StyleSheet.create((theme) => ({
  tab: {
    flex: 1,
    height: boardText(theme, 58),
    padding: 2,
    borderRadius: 11,
    backgroundColor: BOARD.annunciatorCase,
  },
  tabPressed: {
    transform: [{ translateY: 1 }],
  },
  lens: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 3,
    borderRadius: 9,
    backgroundColor: "#111114",
    boxShadow: "inset 0 0 0 1px #2b2b32",
  },
  lensNeed: {
    backgroundColor: theme.colors.signature,
    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.2), inset 0 -14px 22px rgba(20,8,60,0.45)",
  },
  lensFinished: {
    backgroundColor: BOARD.amberLens,
    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.2), inset 0 -14px 22px ${BOARD.amberLensEdge}`,
  },
  lensWorking: {
    backgroundColor: BOARD.greenLens,
    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.2), inset 0 -14px 22px ${BOARD.greenLensEdge}`,
  },
  tabCount: {
    color: "#c9c9d2",
    fontSize: boardText(theme, 21),
    lineHeight: boardText(theme, 25),
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  tabLabel: {
    maxWidth: "100%",
    color: BOARD.muted,
    // Three lamps share the list's width, so bigger than this a word loses its end.
    fontSize: Math.min(boardText(theme, 12.5), 13),
    lineHeight: boardText(theme, 16),
    fontWeight: "600",
  },
  tabLit: {
    color: "#ffffff",
  },
  list: {
    flex: 1,
    minHeight: 0,
    borderTopWidth: 1,
    borderTopColor: "#101013",
  },
  rows: {
    gap: ROW_GAP,
    padding: 10,
  },
  empty: {
    paddingVertical: 22,
    paddingHorizontal: 8,
    textAlign: "center",
    color: BOARD.muted,
    fontSize: boardText(theme, 15),
  },
  group: {
    paddingTop: 8,
    paddingHorizontal: 12,
    color: BOARD.muted,
    fontSize: boardText(theme, 13),
    fontWeight: "600",
  },
  row: {
    paddingVertical: 9,
    paddingHorizontal: 11,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: BOARD.rowBorder,
    backgroundColor: BOARD.card,
  },
  rowPressed: {
    backgroundColor: "#1a1a20",
  },
  rowSelected: {
    backgroundColor: "#2a2140",
    borderColor: theme.colors.signature,
    boxShadow: `inset 0 0 0 1px ${theme.colors.signature}`,
  },
  rowTop: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 8,
  },
  rowTitle: {
    flex: 1,
    minWidth: 0,
    color: BOARD.text,
    fontSize: boardText(theme, 16),
    lineHeight: boardText(theme, 22),
    fontWeight: "700",
  },
  rowTime: {
    flexShrink: 0,
    color: "#b9b2d0",
    fontFamily: theme.fontFamily.mono,
    fontSize: boardText(theme, 13),
    fontWeight: "600",
  },
  rowPlace: {
    color: BOARD.muted,
    fontSize: boardText(theme, 13),
    lineHeight: boardText(theme, 18),
  },
  rowLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 4,
  },
  rowWords: {
    flex: 1,
    minWidth: 0,
    fontSize: boardText(theme, 14),
    lineHeight: boardText(theme, 19),
  },
  lineAsk: {
    color: BOARD.tagText,
  },
  lineDone: {
    color: BOARD.greenText,
  },
  lineFailed: {
    color: "#fecaca",
  },
  lineTodo: {
    color: BOARD.cardBody,
  },
  older: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 10,
  },
  olderPressed: {
    backgroundColor: BOARD.row,
  },
  olderArrow: {
    color: BOARD.muted,
    fontSize: boardText(theme, 18),
  },
  olderArrowOpen: {
    transform: [{ rotate: "90deg" }],
  },
  olderText: {
    color: BOARD.muted,
    fontSize: boardText(theme, 14),
    fontWeight: "600",
  },
}));
