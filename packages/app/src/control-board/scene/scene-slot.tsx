import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import {
  Image,
  Text,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import * as Clipboard from "expo-clipboard";
import { BOARD } from "../board-colors";
import { Key } from "../keycap";
import { Lamp } from "../parts";
import { describeSceneDevice } from "./device";
import { formatEntry, sceneCopyLine } from "./readout";
import { SCENE_CORNER_RADIUS } from "./host-model";
import { setSceneShown, setSceneSlot, useSceneStore } from "./scene-store";
import { summarizeEntries } from "./stats";

// The board's side of the scene test (docs/control-board.md, "Scene (test)"): the window the
// root host's web view sits over, with the shipped still under it, and the numbers.

const STILL = require("../../../assets/images/control-board-scene-still.jpg");

/**
 * The scene's window. It shows the still until the page draws; `covered` hides the web view while
 * something of the board (its settings) sits on top, since the view floats above the whole board.
 */
export function SceneSlot({
  covered,
  layout,
  style,
}: {
  covered: boolean;
  /** Board layout and window size, as `wide 1180x820`, for the copied numbers. */
  layout: string;
  style?: StyleProp<ViewStyle>;
}): ReactElement {
  const { t } = useTranslation();
  const ref = useRef<View>(null);
  const dimensions = useWindowDimensions();
  const measured = useRef(false);
  const coveredRef = useRef(covered);
  coveredRef.current = covered;

  const measure = useCallback(() => {
    ref.current?.measureInWindow((x, y, width, height) => {
      if (width <= 0 || height <= 0) return;
      setSceneSlot({ x, y, width, height }, layout);
      measured.current = true;
      setSceneShown(!coveredRef.current);
    });
  }, [layout]);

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
      style={[styles.slot, style]}
      onLayout={measure}
      testID="board-scene"
      accessibilityLabel={t("board.sceneLabel")}
    >
      <Image source={STILL} style={styles.still} resizeMode="cover" />
    </View>
  );
}

const COPIED_MS = 1500;

export function SceneReadout({ style }: { style?: StyleProp<ViewStyle> }): ReactElement {
  const { t } = useTranslation();
  const numbers = useSceneStore((state) => state.numbers);
  const live = useSceneStore((state) => state.live);
  const layout = useSceneStore((state) => state.layout);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const handleCopy = useCallback(() => {
    const line = sceneCopyLine(useSceneStore.getState().numbers, {
      device: describeSceneDevice(),
      layout,
    });
    void Clipboard.setStringAsync(line).then(() => setCopied(true));
  }, [layout]);

  const none = "–";
  const test = numbers.test;
  const run = test
    ? t("board.sceneRun", { avg: test.avgFps, low: test.low1Fps, worst: test.worstMs })
    : t("board.sceneRunNone");
  return (
    <View style={[styles.readout, style]} testID="board-scene-readout">
      <View style={styles.lines}>
        <View style={styles.statusRow}>
          <Lamp on={live} tone="green" small />
          <Text style={styles.status} numberOfLines={1} testID="board-scene-status">
            {live ? t("board.sceneLive") : t("board.sceneLoading")}
          </Text>
          <Text style={styles.line} numberOfLines={1} testID="board-scene-entry">
            {t("board.sceneEntry", {
              warm: formatEntry(summarizeEntries(numbers.entries.warm)) ?? none,
              cold: formatEntry(summarizeEntries(numbers.entries.cold)) ?? none,
            })}
          </Text>
        </View>
        <Text style={styles.line} numberOfLines={1} testID="board-scene-run">
          {numbers.noWebgl ? t("board.sceneNoWebgl") : run}
        </Text>
        <Text style={styles.line} numberOfLines={1} testID="board-scene-now">
          {t("board.sceneNow", {
            fps: numbers.fpsNow ?? none,
            hz: numbers.hz ?? none,
            touch: numbers.touch?.p95Ms ?? none,
          })}
        </Text>
        <Text style={styles.note} numberOfLines={1}>
          {t("board.scenePageOnly", { gpu: numbers.gpu ?? none })}
        </Text>
      </View>
      <Key
        label={copied ? t("board.sceneCopied") : t("board.sceneCopy")}
        small
        tone="dark"
        onPress={handleCopy}
        testID="board-scene-copy"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  slot: {
    overflow: "hidden",
    borderRadius: SCENE_CORNER_RADIUS,
    backgroundColor: "#0d1016",
  },
  still: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    width: "100%",
    height: "100%",
  },
  readout: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  lines: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  status: {
    color: BOARD.text,
    fontSize: 12,
    fontWeight: "700",
  },
  line: {
    flexShrink: 1,
    color: BOARD.text,
    fontSize: 12,
    fontVariant: ["tabular-nums"],
  },
  note: {
    color: BOARD.muted,
    fontSize: 11,
  },
});
