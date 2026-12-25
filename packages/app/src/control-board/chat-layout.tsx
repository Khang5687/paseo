import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { Keyboard, Text, View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PressHighlight } from "@/components/ui/press-highlight";
import { KeyboardRoom } from "@/keyboard/shift";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { AnswerScrollView, AnswerTypingArea } from "./answer-typing";
import { BOARD } from "./board-colors";
import {
  BOARD_CHAT_LAYOUT,
  settleQuestionSheet,
  sheetBarClearance,
  type BoardChatTarget,
} from "./chat-side";
import { BoardChatSide } from "./chat-side-view";
import { Lamp, Panel } from "./parts";
import { setQuestionUp, useBoardPlace } from "./place-store";
import { boardText } from "./text-size";

// How chat and question share the screen (docs/control-board.md, "Chat beside the question"). The
// sizes are in `BOARD_CHAT_LAYOUT`.

interface ChatLayoutProps {
  target: BoardChatTarget;
  /** The window y app toasts must clear; null once the chat side is gone. */
  onHeadBottom: (bottom: number | null) => void;
  /** The question. */
  children: ReactNode;
}

/** One mount per chat: what one chat opened (a picture, a file) never shows over the next. */
export function mountKey({ serverId, workspaceId, agentId }: BoardChatTarget): string {
  return `${serverId}:${workspaceId}:${agentId}`;
}

/** A phone on its side: the question left, its chat right. */
export function BoardChatSplit({
  questionHasHead,
  target,
  onHeadBottom,
  belowHeight,
  children,
}: ChatLayoutProps & {
  /** The question's head (its wait timer) is the one toasts must clear. */
  questionHasHead: boolean;
  /** What the board draws under the split, down to the safe area; the keyboard may cover it. */
  belowHeight: number;
}): ReactElement {
  return (
    <View style={styles.flex}>
      <View style={styles.side}>
        <View style={styles.sideQuestion}>
          <AnswerTypingArea below={belowHeight}>{children}</AnswerTypingArea>
        </View>
        <Panel style={styles.chatPanel}>
          <BoardChatSide
            key={mountKey(target)}
            target={target}
            onHeadBottom={questionHasHead ? undefined : onHeadBottom}
          />
        </Panel>
      </View>
      <KeyboardRoom below={belowHeight} />
    </View>
  );
}

const SHEET_ANIMATION = { duration: 220 };

/**
 * Phone: the chat full screen, with its question in a bar at the bottom. Tapping the bar or pulling
 * it up brings the whole question (a `SheetQuestion`) over the chat, with the board's own keys under
 * it.
 */
export function BoardChatPhone({
  target,
  onHeadBottom,
  barTitle,
  barText,
  waiting,
  topInset,
  bottomInset,
  children,
}: ChatLayoutProps & {
  barTitle: string;
  barText: string;
  /** The chat waits on the owner; lights the bar's lamp. */
  waiting: boolean;
  topInset: number;
  bottomInset: number;
}): ReactElement {
  const { t } = useTranslation();
  const raised = useBoardPlace((state) => state.questionUp);
  const [height, setHeight] = useState(0);
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => setHeight(event.nativeEvent.layout.height),
    [],
  );
  const { phoneBarHeight, phoneSheetTopGap } = BOARD_CHAT_LAYOUT;
  const barHeight = phoneBarHeight + bottomInset;
  const fullHeight = Math.max(barHeight, height - topInset - phoneSheetTopGap);

  const sheetHeight = useSharedValue(barHeight);
  const dragFrom = useSharedValue(barHeight);
  useEffect(() => {
    sheetHeight.value = withTiming(raised ? fullHeight : barHeight, SHEET_ANIMATION);
  }, [barHeight, fullHeight, raised, sheetHeight]);
  const settle = useCallback((up: boolean) => {
    // Whichever half goes away takes its keyboard along.
    Keyboard.dismiss();
    setQuestionUp(up);
  }, []);
  const toggle = useCallback(() => settle(!raised), [raised, settle]);
  const drag = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetY([-8, 8])
        .onBegin(() => {
          dragFrom.value = sheetHeight.value;
        })
        .onUpdate((event) => {
          sheetHeight.value = Math.min(
            fullHeight,
            Math.max(barHeight, dragFrom.value - event.translationY),
          );
        })
        .onEnd((event) => {
          const up = settleQuestionSheet({
            height: sheetHeight.value,
            barHeight,
            fullHeight,
            velocityY: event.velocityY,
          });
          sheetHeight.value = withTiming(up ? fullHeight : barHeight, SHEET_ANIMATION);
          scheduleOnRN(settle, up);
        }),
    [barHeight, dragFrom, fullHeight, settle, sheetHeight],
  );
  const sheetStyle = useAnimatedStyle(() => ({ height: sheetHeight.value }), [sheetHeight]);
  // Down, the bottom safe area would show the question's top edge under the bar.
  const questionStyle = useAnimatedStyle(
    () => ({ opacity: sheetHeight.value > barHeight ? 1 : 0 }),
    [barHeight, sheetHeight],
  );
  const accessibilityState = useMemo(() => ({ expanded: raised }), [raised]);

  return (
    <View style={styles.flex} onLayout={handleLayout}>
      <View style={[styles.phoneChat, { paddingTop: topInset }]}>
        <BoardChatSide
          key={mountKey(target)}
          target={target}
          covered={raised}
          onHeadBottom={onHeadBottom}
        />
        <KeyboardRoom below={phoneBarHeight} />
        <View style={inlineUnistylesStyle({ height: barHeight })} />
      </View>
      <Animated.View style={[styles.sheet, sheetStyle]}>
        <GestureDetector gesture={drag}>
          <View collapsable={false}>
            <PressHighlight
              onPress={toggle}
              accessibilityRole="button"
              accessibilityState={accessibilityState}
              accessibilityLabel={t(raised ? "board.questionDown" : "board.questionUp")}
              testID="board-chat-question-bar"
              style={styles.bar}
              highlightStyle={styles.barPressed}
            >
              <View style={styles.grip} />
              <BarWords
                waiting={waiting}
                title={barTitle}
                text={raised ? t("board.questionDown") : barText}
              />
            </PressHighlight>
          </View>
        </GestureDetector>
        <Animated.View
          style={[
            styles.sheetQuestion,
            inlineUnistylesStyle({ height: Math.max(0, fullHeight - phoneBarHeight) }),
            questionStyle,
          ]}
          accessibilityElementsHidden={!raised}
          importantForAccessibility={raised ? "auto" : "no-hide-descendants"}
          aria-hidden={!raised}
          testID="board-chat-question-sheet"
        >
          {children}
        </Animated.View>
      </Animated.View>
    </View>
  );
}

function BarWords({
  waiting,
  title,
  text,
}: {
  waiting: boolean;
  title: string;
  text: string;
}): ReactElement {
  return (
    <View style={styles.barRow}>
      <Lamp on={waiting} small />
      <View style={styles.barWords}>
        <Text style={styles.barTitle} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.barText} numberOfLines={1}>
          {text}
        </Text>
      </View>
    </View>
  );
}

/**
 * The question inside the phone's sheet: it scrolls, and gives way to its own keyboard. The
 * keyboard covers the bar of keys under it first.
 */
export function SheetQuestion({
  bottomInset,
  children: [question, bar],
}: {
  bottomInset: number;
  /** The question, then the bar of keys, which pads itself for the bottom safe area. */
  children: [ReactElement, ReactElement];
}): ReactElement {
  const [barHeight, setBarHeight] = useState(0);
  const handleBarLayout = useCallback(
    (event: LayoutChangeEvent) => setBarHeight(event.nativeEvent.layout.height),
    [],
  );
  const below = sheetBarClearance(barHeight, bottomInset);
  return (
    <AnswerTypingArea below={below}>
      <AnswerScrollView style={styles.flex} contentContainerStyle={styles.sheetContent}>
        {question}
      </AnswerScrollView>
      <KeyboardRoom below={below} />
      <View onLayout={handleBarLayout}>{bar}</View>
    </AnswerTypingArea>
  );
}

const styles = StyleSheet.create((theme) => ({
  flex: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  side: {
    flex: 1,
    minHeight: 0,
    flexDirection: "row",
    gap: 12,
  },
  sideQuestion: {
    // Whole numbers: with grow factors under 1 the two would leave a gap.
    flexGrow: 100 * BOARD_CHAT_LAYOUT.sideQuestionShare,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
  },
  chatPanel: {
    flexGrow: 100 * (1 - BOARD_CHAT_LAYOUT.sideQuestionShare),
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
  },
  grip: {
    alignSelf: "center",
    width: 48,
    height: 5,
    borderRadius: 3,
    backgroundColor: "#5a5b66",
  },
  phoneChat: {
    flex: 1,
    minHeight: 0,
    backgroundColor: BOARD.panelFace,
  },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    overflow: "hidden",
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    borderTopWidth: 1,
    borderTopColor: "#34353d",
    backgroundColor: BOARD.panelFace,
    boxShadow: "0 -6px 18px rgba(0,0,0,0.5)",
  },
  bar: {
    height: BOARD_CHAT_LAYOUT.phoneBarHeight,
    paddingTop: 8,
    paddingHorizontal: 16,
    gap: 7,
    backgroundColor: BOARD.panelFace,
  },
  barPressed: {
    backgroundColor: "#26272e",
  },
  barRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  barWords: {
    flex: 1,
    minWidth: 0,
  },
  barTitle: {
    color: BOARD.text,
    fontSize: boardText(theme, 15),
    fontWeight: "600",
  },
  barText: {
    color: BOARD.muted,
    fontSize: boardText(theme, 13),
  },
  sheetQuestion: {
    backgroundColor: BOARD.background,
  },
  sheetContent: {
    paddingTop: 10,
    paddingHorizontal: 10,
    paddingBottom: 12,
  },
}));
