import { useCallback, useEffect, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import * as Clipboard from "expo-clipboard";
import { BOARD } from "../board-colors";
import { Key } from "../keycap";
import { describeSceneDevice } from "./device";
import { sceneCopyLine } from "./readout";
import { useSceneStore } from "./scene-store";
import { boardText } from "../text-size";

const COPIED_MS = 1500;

/**
 * The street's speed on this device, in the board's settings: the 20 s test, its result and Copy.
 * The street does not draw under the settings, so Test closes them (`onRun`).
 */
export function StreetReadout({ onRun }: { onRun: () => void }): ReactElement {
  const { t } = useTranslation();
  const numbers = useSceneStore((state) => state.numbers);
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
  const handleRun = useCallback(() => {
    useSceneStore.setState({ test: "wanted" });
    onRun();
  }, [onRun]);

  const none = "–";
  const test = numbers.test;
  return (
    <View style={styles.readout} testID="board-street-readout">
      <View style={styles.lines}>
        <Text style={styles.line} numberOfLines={2} testID="board-street-run">
          {test
            ? t("board.streetRun", { avg: test.avgFps, low: test.low1Fps, worst: test.worstMs })
            : t("board.streetRunNone")}
        </Text>
        <Text style={styles.note} numberOfLines={1}>
          {t("board.streetNow", { fps: numbers.fpsNow ?? none, hz: numbers.hz ?? none })}
        </Text>
      </View>
      <Key label={t("board.streetTest")} small onPress={handleRun} testID="board-street-test" />
      <Key
        label={copied ? t("board.streetCopied") : t("board.streetCopy")}
        small
        tone="quiet"
        onPress={handleCopy}
        testID="board-street-copy"
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  readout: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 8,
  },
  lines: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  line: {
    color: BOARD.text,
    fontSize: boardText(theme, 12),
    fontVariant: ["tabular-nums"],
  },
  note: {
    color: BOARD.muted,
    fontSize: boardText(theme, 11),
    fontVariant: ["tabular-nums"],
  },
}));
