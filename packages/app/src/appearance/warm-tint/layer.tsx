import { useEffect, useState, type RefObject } from "react";
import { StyleSheet, View } from "react-native";
import {
  nextWindow,
  registerWindow,
  selectWindowTinted,
  useWarmTintStore,
  WARM_TINT_COLOR,
} from "./store";

export type ModalShownRef = RefObject<(() => void) | null>;

/** The tint over the app's own window. Mounted once, last in the root. */
export function RootWarmTint() {
  const tinted = useWarmTintStore((state) => selectWindowTinted(state, null));
  return tinted ? <Tint /> : null;
}

/**
 * The tint inside one native modal. The modal calls `shownRef` once its window is on screen; until
 * then the window below keeps the tint, so the screen never shows it twice or not at all.
 */
export function ModalWarmTint({ shownRef }: { shownRef: ModalShownRef }) {
  const [window, setWindow] = useState<number | null>(null);
  useEffect(() => {
    shownRef.current = () => setWindow(nextWindow());
    return () => {
      shownRef.current = null;
    };
  }, [shownRef]);

  const warm = useWarmTintStore((state) => state.warm);
  useEffect(() => {
    if (window === null || !warm) return;
    return registerWindow(window);
  }, [warm, window]);

  const tinted = useWarmTintStore((state) => window !== null && selectWindowTinted(state, window));
  return tinted ? <Tint /> : null;
}

function Tint() {
  return <View pointerEvents="none" style={styles.tint} testID="warm-tint" />;
}

const styles = StyleSheet.create({
  tint: { ...StyleSheet.absoluteFill, backgroundColor: WARM_TINT_COLOR },
});
