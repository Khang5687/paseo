import { useMemo, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useComfortPart } from "@/appearance/comfort";
import { bySizing, type LayoutValue } from "@/components/ui/control-sizing";
import { isNative } from "@/constants/platform";
import { useRevealsWithoutHover } from "@/hooks/hover-reveal";
import type { Theme } from "@/styles/theme";

interface SlopEdges {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface TouchSlop extends SlopEdges {
  /** The room while the Comfort switch's bigger buttons are on, up to a 44pt target. */
  bigger?: SlopEdges;
}

/**
 * The room around each small icon in the row under a message. The row's touch gap
 * (`messageActionGap`) is twice the side slop, so neighbours never overlap.
 */
export const MESSAGE_ACTION_SLOP: TouchSlop = {
  top: 9,
  bottom: 13,
  left: 8,
  right: 8,
  bigger: { top: 9, bottom: 13, left: 11, right: 11 },
};

/**
 * The room that takes a touch-sized `sm` button from 32pt to 44pt. On the web it is measured from
 * inside the button's 1px border, hence 7 and not 6.
 */
export const SMALL_BUTTON_SLOP: TouchSlop = { top: 7, bottom: 7, left: 0, right: 0 };
export const SMALL_ICON_BUTTON_SLOP: TouchSlop = { top: 7, bottom: 7, left: 7, right: 7 };

export function messageActionGap(theme: Pick<Theme, "biggerButtons">): LayoutValue {
  return bySizing({ touch: theme.biggerButtons ? 22 : 16, pointer: 8 });
}

/**
 * Lets a finger hit a control outside its drawn box, for controls the layout has no room to draw
 * bigger. Spread `hitSlop` on the pressable and render `area` inside it: react-native-web drops
 * `hitSlop`, so on a touch screen in a browser an invisible child takes the extra presses.
 */
export function useTouchSlop(slop: TouchSlop | null): {
  hitSlop: SlopEdges | undefined;
  area: ReactElement | null;
} {
  const touch = useRevealsWithoutHover();
  const biggerButtons = useComfortPart("biggerButtons");
  return useMemo(() => {
    const edges = biggerButtons && slop?.bigger ? slop.bigger : slop;
    if (!touch || !edges) return { hitSlop: undefined, area: null };
    if (isNative) return { hitSlop: edges, area: null };
    return { hitSlop: undefined, area: <View style={styles.area(edges)} /> };
  }, [biggerButtons, slop, touch]);
}

const styles = StyleSheet.create({
  area: (slop: SlopEdges) => ({
    position: "absolute",
    top: -slop.top,
    bottom: -slop.bottom,
    left: -slop.left,
    right: -slop.right,
  }),
});
