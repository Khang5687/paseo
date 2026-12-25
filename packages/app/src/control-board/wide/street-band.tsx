import { useEffect, useMemo, type ReactElement, type ReactNode } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { afterTyping } from "../answer-typing";
import { OverStreet } from "../scene/scene-overlay";
import { SceneSlot } from "../scene/scene-slot";
import { onSceneTap, useSceneStore, type SceneTap } from "../scene/scene-store";
import { streetWindow, type StreetState } from "./layout";
import { boardText } from "../text-size";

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
  const { t } = useTranslation();
  const { width, height } = useWindowDimensions();
  const testing = useSceneStore((scene) => scene.test !== "none");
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
      <OverStreet>
        {testing ? (
          <Text style={styles.testing} numberOfLines={1}>
            {t("board.streetTesting")}
          </Text>
        ) : null}
        {children}
      </OverStreet>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  testing: {
    paddingHorizontal: 18,
    color: "#ffffff",
    fontSize: boardText(theme, 15),
    lineHeight: boardText(theme, 22),
    fontWeight: "600",
    textShadow: "0 1px 5px #000000",
  },
  band: {
    flexShrink: 0,
  },
  big: {
    flex: 1,
    minHeight: 0,
  },
}));
