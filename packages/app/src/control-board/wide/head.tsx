import { useCallback, useEffect, useId, useRef, type ReactElement, type ReactNode } from "react";
import { Text, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { BOARD } from "../board-colors";
import { formatElapsedMinutes } from "../model";
import { MINUTE_MS, useNow } from "../use-now";
import { HEAD_HEIGHT, isNarrowWindow } from "./layout";
import { boardText } from "../text-size";

// The head of the wide board's right side: whose chat it is, or what the street shows, with the
// keys that act on it. It sits on the street's lower edge, or on top of the chat with no street.

const SHADE = "#141519";
const SHADE_LIFT = 54;

/** Darkens the street under the words. Three stops: Android draws a fourth one wrong. */
function Shade(): ReactElement {
  // React's own ids hold characters an SVG reference may not.
  const id = `board-shade-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <View style={styles.shade} pointerEvents="none">
      {/* A view box, as iOS keeps the old size of a rect in percent when he turns the iPad. */}
      <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={id} x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset={0} stopColor={SHADE} stopOpacity={0} />
            <Stop offset={0.45} stopColor={SHADE} stopOpacity={0.72} />
            <Stop offset={1} stopColor={SHADE} stopOpacity={0.96} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

export function WideHead({
  title,
  titleTestID,
  sub,
  lead,
  overStreet,
  tall = false,
  windowWidth,
  onBottom,
  children,
  testID,
}: {
  title: string;
  titleTestID?: string;
  /** Under the title: words, or words with the project's key among them. */
  sub?: ReactNode;
  /** Before the title: the clock. */
  lead?: ReactNode;
  overStreet: boolean;
  /** Over the big street, whose shade starts higher. */
  tall?: boolean;
  windowWidth: number;
  /** The window y it ends at, for app toasts; null once it is gone. */
  onBottom?: (bottom: number | null) => void;
  /** Its keys. */
  children?: ReactNode;
  testID?: string;
}): ReactElement {
  const ref = useRef<View>(null);
  const handleLayout = useCallback(() => {
    ref.current?.measureInWindow((_x, y, _width, height) => onBottom?.(y + height));
  }, [onBottom]);
  useEffect(() => () => onBottom?.(null), [onBottom]);
  return (
    <View
      ref={ref}
      onLayout={handleLayout}
      style={[
        styles.head,
        isNarrowWindow(windowWidth) ? styles.headNarrow : null,
        overStreet ? null : styles.headPlain,
        tall ? styles.headTall : null,
      ]}
      pointerEvents="box-none"
      testID={testID}
    >
      {overStreet ? <Shade /> : null}
      {lead}
      <View style={styles.who} pointerEvents="box-none">
        <Text style={styles.title} numberOfLines={1} testID={titleTestID}>
          {title}
        </Text>
        {sub ? (
          <View style={styles.sub} pointerEvents="box-none">
            {typeof sub === "string" ? <HeadWords>{sub}</HeadWords> : sub}
          </View>
        ) : null}
      </View>
      {children}
    </View>
  );
}

export function HeadWords({ children }: { children: ReactNode }): ReactElement {
  return (
    <Text style={styles.words} numberOfLines={1}>
      {children}
    </Text>
  );
}

type HeadTime = "waiting" | "working" | "finished" | "failed";

/** "waiting 2h 40m", new each minute. */
export function HeadTimeWords({ state, since }: { state: HeadTime; since: number }): ReactElement {
  const { t } = useTranslation();
  const time = formatElapsedMinutes(useNow(MINUTE_MS) - since);
  return (
    <Text style={[styles.words, styles.time]} numberOfLines={1}>
      {`·  ${t(`board.wide.time.${state}`, { time })}`}
    </Text>
  );
}

/** The big clock over the street while nothing waits. */
export function HeadClock(): ReactElement {
  const now = useNow(MINUTE_MS);
  const { i18n } = useTranslation();
  return (
    <Text style={styles.clock} numberOfLines={1} testID="board-clock">
      {new Date(now).toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" })}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: HEAD_HEIGHT,
    paddingTop: 10,
    paddingBottom: 8,
    paddingLeft: 18,
    paddingRight: 12,
  },
  headNarrow: {
    paddingLeft: 14,
  },
  headPlain: {
    borderBottomWidth: 1,
    borderBottomColor: "#101013",
  },
  headTall: {
    paddingBottom: 14,
  },
  shade: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    // Over the head's own height, so the words stand in the dark part.
    top: -SHADE_LIFT / 2,
  },
  who: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: "#ffffff",
    fontSize: boardText(theme, 19),
    lineHeight: boardText(theme, 24),
    fontWeight: "700",
    textShadow: "0 1px 5px #000000",
  },
  sub: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 20,
  },
  words: {
    flexShrink: 1,
    color: "#c9c9d3",
    fontSize: boardText(theme, 13.5),
    lineHeight: boardText(theme, 20),
    textShadow: "0 1px 5px #000000",
  },
  // The project and the host give way to it.
  time: {
    flexShrink: 0,
  },
  clock: {
    color: "#efe9ff",
    fontFamily: theme.fontFamily.mono,
    fontSize: boardText(theme, 54),
    lineHeight: boardText(theme, 60),
    fontWeight: "300",
    letterSpacing: -2.5,
    marginRight: 6,
    textShadow: `0 0 26px ${BOARD.lcdGlow}`,
  },
}));
