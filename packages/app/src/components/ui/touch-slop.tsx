import { useMemo, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { isNative } from "@/constants/platform";
import { useRevealsWithoutHover } from "@/hooks/hover-reveal";

export interface TouchSlop {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * The room around each small icon in the row under a message. The row's touch gap
 * (`MESSAGE_ACTION_GAP`) is twice the side slop, so neighbours never overlap.
 */
export const MESSAGE_ACTION_SLOP: TouchSlop = { top: 9, bottom: 13, left: 8, right: 8 };
export const MESSAGE_ACTION_GAP = { touch: 16, pointer: 8 };

/**
 * Lets a finger hit a control outside its drawn box, for controls the layout has no room to draw
 * bigger. Spread `hitSlop` on the pressable and render `area` inside it: react-native-web drops
 * `hitSlop`, so on a touch screen in a browser an invisible child takes the extra presses.
 */
export function useTouchSlop(slop: TouchSlop): {
  hitSlop: TouchSlop | undefined;
  area: ReactElement | null;
} {
  const touch = useRevealsWithoutHover();
  return useMemo(() => {
    if (!touch) return { hitSlop: undefined, area: null };
    if (isNative) return { hitSlop: slop, area: null };
    return { hitSlop: undefined, area: <View style={styles.area(slop)} /> };
  }, [slop, touch]);
}

const styles = StyleSheet.create({
  area: (slop: TouchSlop) => ({
    position: "absolute",
    top: -slop.top,
    bottom: -slop.bottom,
    left: -slop.left,
    right: -slop.right,
  }),
});
