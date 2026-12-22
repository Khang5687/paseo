import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet as RNStyleSheet, Text, View } from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { STATUS_RING_STROKE } from "@/components/status-ring/geometry";
import { isNative } from "@/constants/platform";
import type { ProjectStatusCounts } from "@/hooks/sidebar-workspaces-view-model";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import type { Theme } from "@/styles/theme";
import { getStatusDotColor } from "@/utils/status-dot-color";
import { listProjectStatusDots, type ProjectStatusDot } from "./project-strip-model";

const BLINK_HALF_MS = 700;
const DOT_SIZE = 6;
// The waiting mark is the list row's dashed ring at dot size (owner decision Q432). An open ring
// reads lighter than a filled dot, so it gets one pixel more. Four dashes, not the row ring's
// eight: at this size eight dashes blur into a plain circle.
const WAITING_RING_SIZE = DOT_SIZE + 1;
const WAITING_RING_RADIUS = (WAITING_RING_SIZE - STATUS_RING_STROKE) / 2;
const WAITING_RING_DASHES = 4;
const WAITING_RING_DASH = (2 * Math.PI * WAITING_RING_RADIUS) / WAITING_RING_DASHES / 2;
// Half a dash short of twelve o'clock, so a dash sits across the top, as on the row ring.
const WAITING_RING_START_ANGLE = -90 - 360 / WAITING_RING_DASHES / 4;

/**
 * One mark per chat beside a project icon on the strip: purple asks you, red failed, green is done
 * and not opened yet, blue blinks while working, and a blue dashed ring while it only waits on
 * background jobs or subagents. Past four, the last place is a "+".
 */
export function ProjectStatusDots({
  counts,
  direction,
}: {
  counts: ProjectStatusCounts;
  /** The rail stacks them down the icon's right edge; a chip lines them up after its name. */
  direction: "column" | "row";
}) {
  const { dots, more } = listProjectStatusDots(counts);
  if (dots.length === 0) return null;
  return (
    <View
      style={direction === "column" ? styles.column : styles.row}
      pointerEvents="none"
      testID="sidebar-project-status-dots"
    >
      {keyDots(dots).map(({ dot, key }) => (
        <StatusDot key={key} dot={dot} />
      ))}
      {more ? <Text style={styles.more}>+</Text> : null}
    </View>
  );
}

/** Dots of one status are alike; their place within that status keeps each one's key steady. */
function keyDots(dots: readonly ProjectStatusDot[]): Array<{ dot: ProjectStatusDot; key: string }> {
  const seen: Partial<Record<ProjectStatusDot, number>> = {};
  return dots.map((dot) => {
    const nth = seen[dot] ?? 0;
    seen[dot] = nth + 1;
    return { dot, key: `${dot}-${nth}` };
  });
}

function StatusDot({ dot }: { dot: ProjectStatusDot }) {
  if (dot === "running") return <BlinkingDot />;
  return <PlainDot dot={dot} testID={`sidebar-project-status-dot-${dot}`} />;
}

function PlainDot({ dot, testID }: { dot: ProjectStatusDot; testID?: string }) {
  switch (dot) {
    case "needs_input":
      return <View style={[styles.dot, styles.needsInput]} testID={testID} />;
    case "needs_command":
      return <View style={[styles.dot, styles.needsCommand]} testID={testID} />;
    case "failed":
      return <View style={[styles.dot, styles.failed]} testID={testID} />;
    case "attention":
      return <View style={[styles.dot, styles.attention]} testID={testID} />;
    case "running":
      return <View style={[styles.dot, styles.running]} testID={testID} />;
    case "waiting":
      return (
        <View style={styles.waiting} testID={testID}>
          <WaitingRing uniProps={waitingColorMapping} />
        </View>
      );
  }
}

// Wrap the whole SVG: withUnistyles adds a div on web, which cannot sit inside an SVG.
const WaitingRing = withUnistyles(function WaitingRing({ color }: { color?: string }) {
  const center = WAITING_RING_SIZE / 2;
  return (
    <Svg
      width={WAITING_RING_SIZE}
      height={WAITING_RING_SIZE}
      viewBox={`0 0 ${WAITING_RING_SIZE} ${WAITING_RING_SIZE}`}
      {...(isNative
        ? { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" }
        : { "aria-hidden": true })}
    >
      <Circle
        cx={center}
        cy={center}
        r={WAITING_RING_RADIUS}
        fill="none"
        stroke={color}
        strokeWidth={STATUS_RING_STROKE}
        strokeLinecap="butt"
        strokeDasharray={`${WAITING_RING_DASH} ${WAITING_RING_DASH}`}
        transform={`rotate(${WAITING_RING_START_ANGLE} ${center} ${center})`}
      />
    </Svg>
  );
});

// The list row's waiting ring colour (status-ring/waiting.tsx).
const waitingColorMapping = (theme: Theme) => ({
  color: getStatusDotColor({ theme, bucket: "waiting" }) ?? undefined,
});

// Unistyles styles never go on the Animated.View (docs/unistyles.md): it only fades, and the
// themed dot sits inside it.
function BlinkingDot() {
  const reduceMotion = useReducedMotion();
  const opacity = useSharedValue(1);
  useEffect(() => {
    if (reduceMotion) {
      opacity.value = 1;
      return;
    }
    opacity.value = withRepeat(withTiming(0.35, { duration: BLINK_HALF_MS }), -1, true);
    return () => cancelAnimation(opacity);
  }, [opacity, reduceMotion]);
  const animatedStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View
      style={[blinkStyles.box, animatedStyle]}
      testID="sidebar-project-status-dot-running"
    >
      <PlainDot dot="running" />
    </Animated.View>
  );
}

const PROJECT_STATUS_ORDER: ReadonlyArray<[ProjectStatusDot, keyof ProjectStatusCounts]> = [
  ["needs_input", "needsInput"],
  ["needs_command", "command"],
  ["failed", "failed"],
  ["attention", "attention"],
  ["running", "running"],
  ["waiting", "waiting"],
];

const DOT_BY_KIND: Record<keyof ProjectStatusCounts, ProjectStatusDot> = {
  needsInput: "needs_input",
  command: "needs_command",
  failed: "failed",
  attention: "attention",
  running: "running",
  waiting: "waiting",
};

/** One chat's dot in a list of the chats behind the dots: the same color, held still. */
export function ProjectStatusKindDot({ kind }: { kind: keyof ProjectStatusCounts }) {
  return <PlainDot dot={DOT_BY_KIND[kind]} />;
}

/** The exact counts, for the open rail, in the dots' order: a dot and a number per status. */
export function ProjectStatusCountList({ counts }: { counts: ProjectStatusCounts }) {
  const entries = PROJECT_STATUS_ORDER.filter(([, key]) => counts[key] > 0);
  if (entries.length === 0) return null;
  return (
    <View style={styles.counts} testID="sidebar-project-status-counts">
      {entries.map(([dot, key]) => (
        <View key={dot} style={styles.countEntry}>
          <PlainDot dot={dot} />
          <Text style={styles.countText}>{counts[key]}</Text>
        </View>
      ))}
    </View>
  );
}

const STATUS_LABEL_KEYS: Record<ProjectStatusDot, string> = {
  needs_input: "sidebar.projectStrip.statusAsking",
  needs_command: "sidebar.projectStrip.statusCommand",
  failed: "sidebar.projectStrip.statusFailed",
  attention: "sidebar.projectStrip.statusDone",
  running: "sidebar.projectStrip.statusWorking",
  waiting: "sidebar.projectStrip.statusWaiting",
};

/** "Asking you: 1, Working: 2": the counts in words, for tooltips and screen readers. */
export function useProjectStatusLabel(counts: ProjectStatusCounts): string | null {
  const { t } = useTranslation();
  const parts = PROJECT_STATUS_ORDER.filter(([, key]) => counts[key] > 0).map(([dot, key]) =>
    t(STATUS_LABEL_KEYS[dot], { count: counts[key] }),
  );
  return parts.length > 0 ? parts.join(", ") : null;
}

const blinkStyles = RNStyleSheet.create({
  box: { width: DOT_SIZE, height: DOT_SIZE },
});

const styles = StyleSheet.create((theme) => ({
  column: {
    position: "absolute",
    top: 1,
    right: -4,
    alignItems: "center",
    gap: 2,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  dot: {
    width: DOT_SIZE,
    height: DOT_SIZE,
    borderRadius: DOT_SIZE / 2,
  },
  // Every colour comes from the one bucket-to-colour map, so Settings > Appearance > Dot colours
  // repaints these with the sidebar rows.
  needsInput: {
    backgroundColor: getStatusDotColor({ theme, bucket: "needs_input" }) ?? undefined,
  },
  needsCommand: {
    backgroundColor: getStatusDotColor({ theme, bucket: "needs_command" }) ?? undefined,
  },
  failed: {
    backgroundColor: getStatusDotColor({ theme, bucket: "failed" }) ?? undefined,
  },
  attention: {
    backgroundColor: getStatusDotColor({ theme, bucket: "attention" }) ?? undefined,
  },
  running: {
    backgroundColor: getStatusDotColor({ theme, bucket: "running" }) ?? undefined,
  },
  waiting: {
    width: WAITING_RING_SIZE,
    height: WAITING_RING_SIZE,
  },
  more: {
    fontSize: 9,
    lineHeight: 9,
    fontWeight: theme.fontWeight.bold,
    color: theme.colors.foregroundMuted,
  },
  counts: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  countEntry: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  countText: {
    fontSize: 11,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"],
  },
}));
