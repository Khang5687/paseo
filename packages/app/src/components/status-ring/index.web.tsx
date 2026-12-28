import { memo, useMemo, useSyncExternalStore } from "react";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useIndicatorMotion } from "@/components/indicator-motion";
import { type IndicatorLoop, useIndicatorLoop } from "@/components/indicator-motion/loop.web";
import { StatusRingFrame, type StatusRingProps } from "@/components/status-ring/frame";
import {
  STATUS_RING_HEAD_OPACITY,
  STATUS_RING_PERIOD_MS,
  STATUS_RING_SIZE,
  STATUS_RING_STEPS,
  STATUS_RING_STROKE,
} from "@/components/status-ring/geometry";
import type { Theme } from "@/styles/theme";
import { getStatusDotColor } from "@/utils/status-dot-color";

// From one position on the strip to the next. The gap keeps the smoothed edge of a neighbour out
// of the window.
const POSITION_PITCH = STATUS_RING_SIZE + 2;
const STRIP_HEIGHT = STATUS_RING_STEPS * POSITION_PITCH;

/** The quarter at each of its positions, from twelve o'clock on, one below the other. */
function drawQuarters(stroke: number): string {
  const radius = (STATUS_RING_SIZE - stroke) / 2;
  const quarters = Array.from({ length: STATUS_RING_STEPS }, (_, step) => {
    const middle = (step / STATUS_RING_STEPS) * 2 * Math.PI - Math.PI / 2;
    const point = (angle: number) => {
      const x = STATUS_RING_SIZE / 2 + radius * Math.cos(angle);
      const y = STATUS_RING_SIZE / 2 + radius * Math.sin(angle) + step * POSITION_PITCH;
      return `${x.toFixed(3)} ${y.toFixed(3)}`;
    };
    const from = point(middle - Math.PI / 4);
    const to = point(middle + Math.PI / 4);
    return `M${from}A${radius} ${radius} 0 0 1 ${to}`;
  });
  return quarters.join("");
}

// A browser draws a border in whole pixels of the screen, rounded down. The quarter is a path, so
// it does the same by hand, or it would be wider than the track, which is a border.
function borderWidthOnScreen(): number {
  const scale = window.devicePixelRatio;
  return Math.max(1, Math.floor(STATUS_RING_STROKE * scale)) / scale;
}

// Zooming, or moving the window to another screen, resizes the page.
function subscribeToScreenScale(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

// A sidebar full of agents can hold dozens of rings at once; the shared phase keeps them turning as
// one, and a row that appears mid-flight lands in step with the rings already turning.
const TURNING: IndicatorLoop = {
  keyframes: [
    { transform: "translateY(0px)", easing: `steps(${STATUS_RING_STEPS})` },
    { transform: `translateY(-${STRIP_HEIGHT}px)` },
  ],
  durationMs: STATUS_RING_PERIOD_MS,
  phase: "shared",
};

// Wrap the whole SVG: withUnistyles adds a div on web, which cannot sit inside an SVG.
const Quarters = withUnistyles(function Quarters({ color }: { color?: string }) {
  const stroke = useSyncExternalStore(
    subscribeToScreenScale,
    borderWidthOnScreen,
    () => STATUS_RING_STROKE,
  );
  const quarters = useMemo(() => drawQuarters(stroke), [stroke]);
  return (
    <svg
      width={STATUS_RING_SIZE}
      height={STRIP_HEIGHT}
      viewBox={`0 0 ${STATUS_RING_SIZE} ${STRIP_HEIGHT}`}
      aria-hidden
    >
      <path
        d={quarters}
        fill="none"
        stroke={color}
        strokeOpacity={STATUS_RING_HEAD_OPACITY}
        strokeWidth={stroke}
        strokeLinecap="butt"
      />
    </svg>
  );
});

const runningColorMapping = (theme: Theme) => ({
  color: getStatusDotColor({ theme, bucket: "running" }) ?? undefined,
});

/**
 * Web running indicator. The quarter's positions are drawn once on a strip, and the browser's
 * compositor slides the strip past a window of one position; see `loop.web.ts`.
 *
 * Do not turn the quarter instead. While the script moves the loops with a reply's words, Chromium
 * works out the layers of the whole page again for each new rotation of an element inside a box
 * that clips, and a ring always sits in a list that scrolls. A slide has no such cost.
 */
export const StatusRing = memo(function StatusRing({ backdrop }: StatusRingProps) {
  const moving = useIndicatorMotion() === "moving";
  const stripRef = useIndicatorLoop(moving ? TURNING : null);

  return (
    <StatusRingFrame backdrop={backdrop}>
      <View style={styles.window}>
        <View ref={stripRef} style={styles.strip}>
          <Quarters uniProps={runningColorMapping} />
        </View>
      </View>
    </StatusRingFrame>
  );
});

const styles = StyleSheet.create({
  window: {
    position: "absolute",
    width: STATUS_RING_SIZE,
    height: STATUS_RING_SIZE,
    overflow: "hidden",
  },
  strip: { height: STRIP_HEIGHT },
});
