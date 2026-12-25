import { useCallback, useId, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { StyleSheet } from "react-native-unistyles";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useTypedCardInView } from "../answer-typing";
import { BOARD } from "../board-colors";
import { DOCK_SHARE } from "./layout";
import { boardText } from "../text-size";

// The answer box at the foot of the wide board's chat (docs/control-board.md, "The wide board"):
// a row of small keys, the words, which scroll, and the keys that answer, which never do.

const FACE = "#1e1f24";

export function DockBox({
  typing,
  children: [top, ask],
}: {
  /** The keyboard is up: the box takes the room it needs, the chat gets the rest. */
  typing: boolean;
  /** The row of small keys, then the ask as `DockAsk` draws it. */
  children: [ReactElement, ReactElement];
}): ReactElement {
  return (
    <View style={[styles.dock, typing ? null : styles.dockShare]} testID="board-dock">
      <View style={styles.top}>{top}</View>
      {ask}
    </View>
  );
}

/** One ask in the box: its words, and the keys that answer it. */
export function DockAsk({
  note,
  keys,
  keysWrap = false,
  followsEnd = false,
  testID,
  children,
}: {
  /** Over the words: the last SEND did not reach the chat. */
  note?: ReactNode;
  keys: ReactNode;
  keysWrap?: boolean;
  /** New words at the end scroll into view, as a command's output does. */
  followsEnd?: boolean;
  testID?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <>
      <DockBody followsEnd={followsEnd} testID={testID}>
        {note}
        {children}
      </DockBody>
      {keys ? <View style={[styles.keys, keysWrap ? styles.keysWrap : null]}>{keys}</View> : null}
    </>
  );
}

/** The words. A fade at the foot says that there is more under it. */
function DockBody({
  followsEnd,
  testID,
  children,
}: {
  followsEnd: boolean;
  testID?: string;
  children: ReactNode;
}): ReactElement {
  const ref = useRef<ScrollView>(null);
  const size = useRef({ view: 0, content: 0, y: 0 });
  const [more, setMore] = useState(false);
  const update = useCallback((next: Partial<typeof size.current>) => {
    Object.assign(size.current, next);
    const { view, content, y } = size.current;
    setMore(view > 0 && content - view - y > 4);
  }, []);
  const { contentRef, onLayout, onContentLayout } = useTypedCardInView(ref);
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      update({ view: event.nativeEvent.layout.height });
      onLayout(event);
    },
    [onLayout, update],
  );
  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) =>
      update({ y: event.nativeEvent.contentOffset.y }),
    [update],
  );
  const handleContentSize = useCallback(
    (_width: number, content: number) => {
      update({ content });
      if (followsEnd) ref.current?.scrollToEnd({ animated: false });
    },
    [followsEnd, update],
  );
  return (
    <View style={styles.bodyBox}>
      <ScrollView
        ref={ref}
        style={styles.body}
        onLayout={handleLayout}
        onScroll={handleScroll}
        onContentSizeChange={handleContentSize}
        scrollEventThrottle={32}
        keyboardShouldPersistTaps="handled"
        testID={testID}
      >
        <View
          ref={contentRef}
          onLayout={onContentLayout}
          style={styles.bodyContent}
          collapsable={false}
        >
          {children}
        </View>
      </ScrollView>
      {more ? <BodyFade /> : null}
    </View>
  );
}

function BodyFade(): ReactElement {
  // React's own ids hold characters an SVG reference may not.
  const id = `board-fade-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <View style={styles.fade} pointerEvents="none">
      {/* A view box, as iOS keeps the old size of a rect in percent when he turns the iPad. */}
      <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={id} x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset={0} stopColor={FACE} stopOpacity={0} />
            <Stop offset={1} stopColor={FACE} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

/** One line under the chat: its composer is over it, or the chat has the whole room. */
export function DockRow({
  asks,
  children,
  testID,
}: {
  /** The chat still waits on him. */
  asks: boolean;
  children: ReactNode;
  testID?: string;
}): ReactElement {
  return (
    <View style={[styles.dock, styles.row, asks ? null : styles.dockCalm]} testID={testID}>
      {children}
    </View>
  );
}

/** A small key in words, for what is not the answer itself. */
export function TextKey({
  label,
  onPress,
  testID,
}: {
  label: string;
  onPress: () => void;
  testID: string;
}): ReactElement {
  return (
    <PressHighlight
      onPress={onPress}
      accessibilityRole="button"
      style={styles.textKey}
      highlightStyle={styles.textKeyPressed}
      testID={testID}
    >
      <Text style={styles.textKeyLabel} numberOfLines={1}>
        {label}
      </Text>
    </PressHighlight>
  );
}

/** The words of an ask, the same in every kind of box. */
export const dockText = StyleSheet.create((theme) => ({
  title: {
    color: "#ffffff",
    fontSize: boardText(theme, 21),
    lineHeight: boardText(theme, 27),
    fontWeight: "700",
  },
  body: {
    color: "#c6c6cf",
    fontSize: boardText(theme, 16),
    lineHeight: boardText(theme, 23),
  },
  lead: {
    flex: 1,
    minWidth: 0,
    color: "#c6c6cf",
    fontSize: boardText(theme, 15),
    lineHeight: boardText(theme, 20),
    fontWeight: "600",
  },
}));

const styles = StyleSheet.create((theme) => ({
  dock: {
    flexShrink: 1,
    minHeight: 0,
    borderTopWidth: 2,
    borderTopColor: theme.colors.signature,
    backgroundColor: FACE,
    overflow: "hidden",
  },
  dockShare: {
    maxHeight: `${DOCK_SHARE * 100}%`,
  },
  dockCalm: {
    borderTopColor: "#34343d",
  },
  row: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: 10,
    rowGap: 6,
    minHeight: 60,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  top: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: 6,
    minHeight: 52,
    paddingTop: 6,
    paddingLeft: 14,
    paddingRight: 8,
  },
  bodyBox: {
    flexShrink: 1,
    minHeight: 0,
  },
  body: {
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0,
  },
  bodyContent: {
    gap: 8,
    paddingTop: 4,
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  fade: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 34,
  },
  keys: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: 8,
    paddingHorizontal: 14,
    paddingBottom: 8,
  },
  keysWrap: {
    flexWrap: "wrap",
  },
  textKey: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 10,
    borderRadius: 9,
  },
  textKeyPressed: {
    backgroundColor: "#2b2c34",
  },
  textKeyLabel: {
    color: BOARD.tagText,
    fontSize: boardText(theme, 14.5),
    fontWeight: "600",
  },
}));
