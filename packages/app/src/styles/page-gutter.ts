import { useMemo } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";

/** `style` with the side margin of a page: narrow on a phone, wider beside a sidebar. */
export function usePageGutter(style?: ViewStyle): StyleProp<ViewStyle> {
  const isCompact = useIsCompactFormFactor();
  return useMemo(() => [style, isCompact ? styles.compact : styles.wide], [isCompact, style]);
}

const styles = StyleSheet.create((theme) => ({
  compact: { paddingHorizontal: theme.spacing[3] },
  wide: { paddingHorizontal: theme.spacing[6] },
}));
