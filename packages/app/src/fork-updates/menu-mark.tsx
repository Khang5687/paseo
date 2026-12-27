import { View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { isNative } from "@/constants/platform";
import type { Theme } from "@/styles/theme";
import { forkUpdateMenuMark } from "./model";
import { useForkUpdatesStore } from "./store";

// Fork-only (Khang5687/paseo): the phone's ☰ button shows the update without a strip: a ring that
// fills while it downloads, then a dot while it waits to install. See "Phone" in
// docs/fork-updates.md.

const RING_SIZE = 32;
const RING_STROKE = 2;
const DOT_SIZE = 8;

const ringColors = (theme: Theme) => ({
  trackColor: theme.colors.surface3,
  progressColor: theme.colors.accent,
});

/** Sits over the ☰ glyph, centered in the button. Draws nothing without an update in progress. */
export function ForkUpdateMenuMark() {
  // A primitive, so the button re-renders only when the ring moves a whole percent.
  const mark = useForkUpdatesStore((state) => {
    const next = forkUpdateMenuMark({
      updateAvailable: state.source?.status.updateAvailable ?? false,
      download: state.download,
    });
    return next?.kind === "ring" ? next.percent : (next?.kind ?? null);
  });
  if (mark === null) return null;
  const ringPercent = typeof mark === "number" ? mark : null;
  const showsDot = mark === "dot";
  return (
    <View style={styles.overlay} pointerEvents="none" testID="fork-update-menu-mark">
      <View style={styles.box}>
        {ringPercent !== null ? (
          <View testID="fork-update-menu-ring">
            <ThemedRing percent={ringPercent} uniProps={ringColors} />
          </View>
        ) : null}
        {showsDot ? <View style={styles.dot} testID="fork-update-menu-dot" /> : null}
      </View>
    </View>
  );
}

// Wrap the whole SVG: withUnistyles adds a div on web, which cannot sit inside an SVG.
const ThemedRing = withUnistyles(function MenuRing({
  percent,
  trackColor,
  progressColor,
}: {
  percent: number;
  trackColor: string;
  progressColor: string;
}) {
  const center = RING_SIZE / 2;
  const radius = (RING_SIZE - RING_STROKE) / 2;
  const circumference = 2 * Math.PI * radius;
  return (
    <Svg
      width={RING_SIZE}
      height={RING_SIZE}
      viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
      {...(isNative
        ? { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" }
        : { "aria-hidden": true })}
    >
      <Circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke={trackColor}
        strokeWidth={RING_STROKE}
      />
      <Circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke={progressColor}
        strokeWidth={RING_STROKE}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference - (percent / 100) * circumference}
        // SVG strokes start at three o'clock; the ring fills clockwise from twelve.
        transform={`rotate(-90 ${center} ${center})`}
      />
    </Svg>
  );
});

const styles = StyleSheet.create((theme) => ({
  overlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  box: {
    width: RING_SIZE,
    height: RING_SIZE,
  },
  dot: {
    position: "absolute",
    top: 2,
    right: 2,
    width: DOT_SIZE,
    height: DOT_SIZE,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
  },
}));
