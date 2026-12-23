import { useEffect, useMemo, type ReactElement, type ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { afterTyping } from "../answer-typing";
import { OverStreet } from "../scene/scene-overlay";
import { SceneSlot } from "../scene/scene-slot";
import { onSceneTap, type SceneTap } from "../scene/scene-store";
import { streetWindow, type StreetState } from "./layout";

/**
 * The street on top of the right side, with the chat's name and keys on its lower edge
 * (docs/control-board.md, "The wide board").
 */
export function StreetBand({
  state,
  covered,
  onTap,
  children,
}: {
  state: StreetState;
  /** Something of the board sits over the street. */
  covered: boolean;
  onTap: (tap: SceneTap) => void;
  /** The head on its lower edge. */
  children: ReactNode;
}): ReactElement {
  const { width, height } = useWindowDimensions();
  const street = useMemo(() => streetWindow(state, height), [height, state]);
  useEffect(() => onSceneTap((tap) => afterTyping(() => onTap(tap))), [onTap]);
  return (
    <View
      style={[
        styles.band,
        street.height === null ? styles.big : inlineUnistylesStyle({ height: street.height }),
      ]}
      testID={`board-street-${state}`}
    >
      <SceneSlot
        covered={covered}
        layout={`wide ${Math.round(width)}x${Math.round(height)}`}
        height={null}
        fit={street.fit}
      />
      <OverStreet>{children}</OverStreet>
    </View>
  );
}

const styles = StyleSheet.create({
  band: {
    flexShrink: 0,
  },
  big: {
    flex: 1,
    minHeight: 0,
  },
});
