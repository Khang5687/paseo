import { useCallback, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PressHighlight } from "@/components/ui/press-highlight";
import { BOARD } from "./board-colors";
import {
  catchUpPartWords,
  catchUpParts,
  catchUpWords,
  type CatchUpCounts,
  type CatchUpKind,
  type CatchUpPart,
} from "./catch-up";
import { Lamp, type LampTone } from "./parts";

// The catch-up line (docs/control-board.md): "6 waiting · 4 finished · 1 failed". Each number is a
// key that opens its list; a part at zero is left out; all zero reads "Nothing needs you".

const TONE: Record<CatchUpKind, LampTone> = { waiting: "ask", finished: "green", failed: "red" };

function PartKey({
  part,
  large,
  onOpen,
}: {
  part: CatchUpPart;
  large: boolean;
  onOpen: (kind: CatchUpKind) => void;
}): ReactElement {
  const { t } = useTranslation();
  const handlePress = useCallback(() => onOpen(part.kind), [onOpen, part.kind]);
  return (
    <PressHighlight
      onPress={handlePress}
      accessibilityRole="button"
      testID={`board-catch-up-${part.kind}`}
      style={styles.part}
      highlightStyle={styles.partPressed}
    >
      <Lamp on tone={TONE[part.kind]} small={!large} />
      <Text style={[styles.partText, large ? styles.partTextLarge : null]}>
        {catchUpPartWords(part, t)}
      </Text>
    </PressHighlight>
  );
}

export function CatchUpLine({
  counts,
  large = false,
  onOpen,
}: {
  counts: CatchUpCounts;
  large?: boolean;
  onOpen: (kind: CatchUpKind) => void;
}): ReactElement {
  const { t } = useTranslation();
  const parts = catchUpParts(counts);
  if (parts.length === 0) {
    return (
      <View style={styles.line} testID="board-catch-up" accessibilityLabel={t("board.idle")}>
        <Lamp on={false} small={!large} />
        <Text style={[styles.partText, styles.idleText, large ? styles.partTextLarge : null]}>
          {t("board.idle")}
        </Text>
      </View>
    );
  }
  return (
    <View style={styles.line} testID="board-catch-up" accessibilityLabel={catchUpWords(counts, t)}>
      {parts.map((part, index) => (
        <View key={part.kind} style={styles.partWrap}>
          {index > 0 ? <Text style={styles.dot}>·</Text> : null}
          <PartKey part={part} large={large} onOpen={onOpen} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  line: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    minHeight: 44,
    columnGap: 2,
  },
  partWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  part: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minHeight: 44,
    paddingHorizontal: 8,
    borderRadius: 8,
  },
  partPressed: {
    backgroundColor: "rgba(255,255,255,0.07)",
  },
  partText: {
    color: BOARD.text,
    fontSize: 14,
    fontWeight: "600",
  },
  partTextLarge: {
    fontSize: 20,
  },
  idleText: {
    color: "#c9c9d2",
    fontWeight: "400",
    paddingLeft: 8,
  },
  dot: {
    color: BOARD.muted,
    fontSize: 16,
  },
});
