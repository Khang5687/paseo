import MaskedView from "@react-native-masked-view/masked-view";
import { useId, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Defs, LinearGradient as SvgLinearGradient, Rect, Stop } from "react-native-svg";
import type { ContentFadeProps, ScrollFade } from "./types";

const NOTHING: ScrollFade = {};

/**
 * Fades a horizontal scroller's content out at its edges. The content itself turns transparent, so
 * what is behind it stays as it is. A gradient painted over the content in the page's colour looks
 * the same on a plain page, and is a dark patch on a background picture (docs/skins.md).
 */
export function ContentFade({ left, right, style, children }: ContentFadeProps) {
  const mask = useMemo(
    () => (
      <View style={styles.mask}>
        <MaskGradient width={left} from={0} to={1} />
        <View style={styles.solid} />
        <MaskGradient width={right} from={1} to={0} />
      </View>
    ),
    [left, right],
  );
  return (
    <MaskedView style={style} maskElement={mask}>
      {children(NOTHING)}
    </MaskedView>
  );
}

function MaskGradient({ width, from, to }: { width: number; from: number; to: number }) {
  // React-generated ids contain characters that are invalid inside SVG fragment references.
  const gradientId = `content-fade-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  if (width === 0) return null;
  return (
    <Svg width={width} height="100%" preserveAspectRatio="none">
      <Defs>
        <SvgLinearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="0%">
          <Stop offset={0} stopColor="#000000" stopOpacity={from} />
          <Stop offset={1} stopColor="#000000" stopOpacity={to} />
        </SvgLinearGradient>
      </Defs>
      <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradientId})`} />
    </Svg>
  );
}

const styles = StyleSheet.create({
  mask: { flex: 1, flexDirection: "row" },
  solid: { flex: 1, backgroundColor: "#000000" },
});
