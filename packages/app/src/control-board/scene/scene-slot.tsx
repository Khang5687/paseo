import { useCallback, useEffect, useRef, type ReactElement } from "react";
import { useWindowDimensions, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import {
  FILLS_WINDOW,
  setSceneShown,
  setSceneSlot,
  useSceneStore,
  type SceneFit,
} from "./scene-store";

/**
 * The street's window on the board (docs/control-board.md, "The street"): the root host's web view
 * sits over it. `covered` hides the web view while something of the board (its settings) sits on
 * top, since the view floats above the whole board. For a screen reader this is the whole street:
 * one line that says what it shows. Everything in it is also a key on the board.
 */
export function SceneSlot({
  covered,
  layout,
  height,
  fit = FILLS_WINDOW,
}: {
  covered: boolean;
  /** Board layout and window size, as `wide 1180x820`, for the copied numbers. */
  layout: string;
  /** Null fills what its parent leaves. */
  height: number | null;
  fit?: SceneFit;
}): ReactElement {
  const { t } = useTranslation();
  const totals = useSceneStore((state) => state.street?.totals);
  const dimensions = useWindowDimensions();
  const ref = useRef<View>(null);
  const measured = useRef(false);
  const coveredRef = useRef(covered);
  coveredRef.current = covered;

  const measure = useCallback(() => {
    ref.current?.measureInWindow((x, y, width, slotHeight) => {
      if (width <= 0 || slotHeight <= 0) return;
      setSceneSlot({ x, y, width, height: slotHeight }, layout, fit);
      measured.current = true;
      setSceneShown(!coveredRef.current);
    });
  }, [fit, layout]);

  // The board can move without the slot's own layout changing: a rotation, the window resizing.
  useEffect(() => {
    measure();
  }, [measure, dimensions.width, dimensions.height]);
  useEffect(() => {
    if (measured.current) setSceneShown(!covered);
  }, [covered]);
  useEffect(() => () => setSceneShown(false), []);

  return (
    <View
      ref={ref}
      style={[
        styles.slot,
        inlineUnistylesStyle({
          ...(height === null ? { flex: 1 } : { height }),
          borderTopLeftRadius: fit.corners.top,
          borderTopRightRadius: fit.corners.top,
          borderBottomLeftRadius: fit.corners.bottom,
          borderBottomRightRadius: fit.corners.bottom,
        }),
      ]}
      onLayout={measure}
      testID="board-scene"
      accessible
      accessibilityRole="image"
      accessibilityLabel={t("board.streetLabel", {
        asks: totals?.asks ?? 0,
        working: totals?.working ?? 0,
        ready: totals ? totals.finished + totals.failed : 0,
      })}
    />
  );
}

const styles = StyleSheet.create({
  slot: {
    overflow: "hidden",
    backgroundColor: "#07080c",
  },
});
