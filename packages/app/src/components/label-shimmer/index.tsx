import { memo, useCallback, useMemo, useState } from "react";
import { Animated, type LayoutChangeEvent, StyleSheet, Text, View } from "react-native";
import MaskedView from "@react-native-masked-view/masked-view";
import Svg, { Defs, Rect, Stop, LinearGradient as SvgLinearGradient } from "react-native-svg";
import { useIndicatorMotion } from "@/components/indicator-motion";
import { supportsMaskedEffects } from "@/constants/platform";
import { sharedIndicatorClock, useRunningClock } from "@/components/indicator-motion/clock";
import { isSameMeasurement } from "./measurements";
import { type LabelShimmerProps, getRowPass, getRowSweep, getShimmerCycle } from "./sweep";

export { useLabelMeasurements } from "./measurements";

const MASK_TEXT = { color: "#000000", opacity: 1 };
const maskIconMapping = () => ({ color: MASK_TEXT.color });

// Plain React Native styles: the band is an `Animated.View` the native animation driver writes to,
// and a theme-tracked style on the same node gives it two writers. See docs/unistyles.md.
const styles = StyleSheet.create({
  overlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    flexDirection: "row",
    alignItems: "center",
    overflow: "hidden",
  },
  track: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    overflow: "hidden",
  },
  maskRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  band: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
  },
  textEnd: {
    flex: 1,
  },
});

/**
 * Native label shimmer: a gradient band slides behind a mask cut in the shape of the label. The
 * native animation driver moves the band; see `indicator-motion/clock.ts`. The band rides the
 * shared clock, so its steps turn over on the same frames as the status rings', and starts its own
 * pass so the highlight enters from the left when it appears. Once past the text it holds still
 * until the next pass; see `getRowPass`.
 */
export const LabelShimmer = memo(function LabelShimmer({
  label,
  secondaryLabel,
  labelStyle,
  secondaryLabelStyle,
  renderQualifier,
  qualifierStyle,
  qualifierTextStyle,
  measurements,
}: LabelShimmerProps) {
  const { rowSize } = measurements;
  // Without an alpha-mask compositor the band would paint as a bare white bar.
  const measured = supportsMaskedEffects && rowSize.width > 0 && rowSize.height > 0;
  const motion = useIndicatorMotion();
  // A held band stays on the clock, so it keeps its place and its pass.
  const sweeping = motion !== "resting" && measured;
  const [gradientId] = useState(
    () => `shimmer-gradient-${Math.random().toString(36).substring(2, 9)}`,
  );
  useRunningClock(sharedIndicatorClock, motion === "moving" && measured);

  const { durationMs, steps } = getShimmerCycle(label, secondaryLabel);
  const { peakWidth, fromX, toX } = getRowSweep(rowSize.width);
  const { width, height } = rowSize;

  // Where the row's text ends: the mask's last view takes what the text leaves of the row. Not
  // measured yet, or right to left, it starts at zero; the band then crosses the whole row.
  const [measuredTextEnd, setTextEnd] = useState(0);
  const handleTextEndLayout = useCallback((event: LayoutChangeEvent) => {
    const { x } = event.nativeEvent.layout;
    setTextEnd((previous) => (isSameMeasurement(previous, x) ? previous : x));
  }, []);
  const textEnd = measuredTextEnd || width;

  const trackStyle = useMemo(() => [styles.track, { width, height }], [height, width]);
  // Built again each time the band appears, so each appearance begins a new pass.
  const position = useMemo(
    () => (sweeping ? sharedIndicatorClock.cycle(durationMs, { steps, phase: "own" }) : null),
    [durationMs, steps, sweeping],
  );
  const bandStyle = useMemo(
    () =>
      position
        ? [
            styles.band,
            { width: peakWidth, height },
            {
              transform: [
                {
                  translateX: position.interpolate(
                    getRowPass({
                      sweep: { peakWidth, fromX, toX },
                      cycle: { durationMs, steps },
                      textEnd,
                    }),
                  ),
                },
              ],
            },
          ]
        : null,
    [durationMs, fromX, height, peakWidth, position, steps, textEnd, toX],
  );
  const maskElement = useMemo(
    () => (
      <View pointerEvents="none" style={[styles.maskRow, { width, height }]}>
        <Text style={[labelStyle, MASK_TEXT]} numberOfLines={1}>
          {label}
        </Text>
        {renderQualifier ? (
          <View style={qualifierStyle}>
            {renderQualifier({
              textStyle: [qualifierTextStyle, MASK_TEXT],
              iconColorMapping: maskIconMapping,
            })}
          </View>
        ) : null}
        {secondaryLabel ? (
          <Text style={[secondaryLabelStyle, MASK_TEXT]} numberOfLines={1}>
            {secondaryLabel}
          </Text>
        ) : null}
        <View style={styles.textEnd} onLayout={handleTextEndLayout} />
      </View>
    ),
    [
      handleTextEndLayout,
      height,
      label,
      labelStyle,
      qualifierStyle,
      qualifierTextStyle,
      renderQualifier,
      secondaryLabel,
      secondaryLabelStyle,
      width,
    ],
  );

  if (!sweeping) {
    return null;
  }

  return (
    <View style={styles.overlay} pointerEvents="none">
      <MaskedView pointerEvents="none" style={trackStyle} maskElement={maskElement}>
        <View pointerEvents="none" style={trackStyle}>
          <Animated.View pointerEvents="none" style={bandStyle}>
            <BandGradient id={gradientId} />
          </Animated.View>
        </View>
      </MaskedView>
    </View>
  );
});

function BandGradient({ id }: { id: string }) {
  return (
    <Svg width="100%" height="100%" preserveAspectRatio="none">
      <Defs>
        <SvgLinearGradient id={id} x1="0%" y1="0%" x2="100%" y2="0%">
          <Stop offset="0%" stopColor="#ffffff" stopOpacity={0} />
          <Stop offset="50%" stopColor="#ffffff" stopOpacity={1} />
          <Stop offset="100%" stopColor="#ffffff" stopOpacity={0} />
        </SvgLinearGradient>
      </Defs>
      <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
}
