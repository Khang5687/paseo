import {
  createContext,
  useCallback,
  useContext,
  useRef,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PressHighlight } from "@/components/ui/press-highlight";
import { afterTyping, useTypedCardInView } from "./answer-typing";
import { BOARD } from "./board-colors";
import { Key } from "./keycap";
import { Engraved } from "./parts";
import { rememberBoardScroll, setBoardView, useBoardPlace } from "./place-store";
import { boardText } from "./text-size";

// Pieces the big area's lists share (docs/control-board.md): a head with Close, a scroll that
// keeps its place across Back, and a project name that opens its project.

/**
 * A list's head in the big area: its engraved name, a count, and Close back to the round. With
 * `onClose` null the wide board's own head has all three, so only the list's other keys are left.
 */
export function BigViewHead({
  title,
  count,
  onClose,
  children,
}: {
  title: string;
  count?: number;
  onClose: (() => void) | null;
  children?: ReactNode;
}): ReactElement | null {
  const { t } = useTranslation();
  if (!onClose) return children ? <View style={styles.head}>{children}</View> : null;
  return (
    <View style={styles.head}>
      <View style={styles.headTitle}>
        <Engraved style={styles.headEngraved}>{title}</Engraved>
        {count === undefined ? null : <Text style={styles.headCount}>{count}</Text>}
      </View>
      {children}
      <Key
        label={t("board.close")}
        small
        tone="quiet"
        onPress={onClose}
        testID="board-view-close"
      />
    </View>
  );
}

/**
 * A scroll that puts itself back where the owner left it: its offset lives in the place store
 * under `area`, and it scrolls there once the content is tall enough. It also brings the box typed
 * in over the keyboard, in an `AnswerTypingArea`.
 */
export function KeptScrollView({
  area,
  scrollRef,
  style,
  contentStyle,
  covered,
  onLayout,
  children,
}: {
  area: string;
  scrollRef?: RefObject<ScrollView | null>;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  /** How much of its foot stays under the keyboard. */
  covered?: number;
  onLayout?: (event: LayoutChangeEvent) => void;
  children: ReactNode;
}): ReactElement {
  const ownRef = useRef<ScrollView>(null);
  const ref = scrollRef ?? ownRef;
  const {
    contentRef,
    onLayout: onTypingLayout,
    onContentLayout,
  } = useTypedCardInView(ref, covered);
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      onTypingLayout(event);
      onLayout?.(event);
    },
    [onLayout, onTypingLayout],
  );
  const restored = useRef(false);
  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) =>
      rememberBoardScroll(area, event.nativeEvent.contentOffset.y),
    [area],
  );
  const handleDrag = useCallback(() => {
    restored.current = true;
  }, []);
  const handleContentSize = useCallback(
    (_width: number, height: number) => {
      if (restored.current) return;
      const y = useBoardPlace.getState().scroll[area] ?? 0;
      if (y <= 0) {
        restored.current = true;
        return;
      }
      if (height <= y) return;
      ref.current?.scrollTo({ y, animated: false });
      restored.current = true;
    },
    [area, ref],
  );
  return (
    <ScrollView
      ref={ref}
      style={style}
      keyboardShouldPersistTaps="handled"
      onLayout={handleLayout}
      onScroll={handleScroll}
      onScrollBeginDrag={handleDrag}
      onContentSizeChange={handleContentSize}
      scrollEventThrottle={32}
    >
      <View ref={contentRef} onLayout={onContentLayout} style={contentStyle} collapsable={false}>
        {children}
      </View>
    </ScrollView>
  );
}

interface ChatPlace {
  serverId: string;
  projectId: string | null;
}

/** Finds the project a chat is in, by its host and project id (`findProjectViewKey`). */
export const ProjectLinksContext = createContext<(place: ChatPlace) => string | null>(() => null);

/**
 * A chat's project name; a key that opens the project in the big area when the board knows the
 * project. Nothing for a chat in no project.
 */
export function ProjectLink({
  serverId,
  projectId,
  name,
  style,
  textStyle,
  testID,
  compact,
}: ChatPlace & {
  name: string | null;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  testID?: string;
  compact?: boolean;
}): ReactElement | null {
  const viewKeyFor = useContext(ProjectLinksContext);
  const viewKey = viewKeyFor({ serverId, projectId });
  const handlePress = useCallback(() => {
    if (viewKey) afterTyping(() => setBoardView({ kind: "project", viewKey }));
  }, [viewKey]);
  if (!name) return null;
  if (!viewKey) {
    return (
      <View style={[styles.projectWords, style]} pointerEvents="none">
        <Text style={[styles.projectPlain, textStyle]} numberOfLines={1}>
          {name}
        </Text>
      </View>
    );
  }
  return (
    <ProjectNameKey
      name={name}
      onPress={handlePress}
      style={style}
      textStyle={textStyle}
      testID={testID}
      compact={compact}
    />
  );
}

const COMPACT_SLOP = { top: 7, bottom: 7 };

/** A project's name as a key: it opens the project in the big area. */
export function ProjectNameKey({
  name,
  onPress,
  style,
  textStyle,
  testID,
  compact = false,
}: {
  name: string;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  testID?: string;
  /** In a rail row: drawn 30 tall, its touch area still 44. */
  compact?: boolean;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <PressHighlight
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={t("board.openProject", { project: name })}
      testID={testID}
      hitSlop={compact ? COMPACT_SLOP : undefined}
      style={[styles.projectKey, compact ? styles.projectKeyCompact : null, style]}
      highlightStyle={styles.projectKeyPressed}
    >
      <Text style={[styles.projectText, textStyle]} numberOfLines={1}>
        {name}
      </Text>
      <Text style={[styles.projectText, styles.projectArrow, textStyle]}>›</Text>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 6,
  },
  headTitle: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  headEngraved: {
    fontSize: boardText(theme, 13),
  },
  headCount: {
    color: "#e6e6ee",
    fontFamily: theme.fontFamily.mono,
    fontSize: boardText(theme, 14),
  },
  projectKey: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 44,
    paddingHorizontal: 10,
    marginLeft: -10,
    borderRadius: 8,
    flexShrink: 1,
    minWidth: 0,
  },
  projectKeyCompact: {
    minHeight: 30,
    paddingHorizontal: 6,
    marginLeft: -6,
  },
  projectKeyPressed: {
    backgroundColor: "rgba(255,255,255,0.06)",
  },
  projectText: {
    flexShrink: 1,
    color: BOARD.tagText,
    fontSize: boardText(theme, 15),
    fontWeight: "600",
    textDecorationLine: "underline",
    textDecorationColor: "rgba(217,204,255,0.35)",
  },
  projectArrow: {
    flexShrink: 0,
    textDecorationLine: "none",
  },
  projectPlain: {
    flexShrink: 1,
    color: "#cfcfd7",
    fontSize: boardText(theme, 15),
  },
}));
