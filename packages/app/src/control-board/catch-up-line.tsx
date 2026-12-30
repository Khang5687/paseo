import { useCallback, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIdleWords } from "./away-line";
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
import { boardText } from "./text-size";

// The catch-up line (docs/control-board.md): "6 waiting · 4 finished · 1 failed". Each number is a
// key that opens its list; a part at zero is left out; all zero reads what `useIdleWords` says. `short`,
// for a thin strip, leaves the words to the lamp's colour and the screen reader.

const TONE: Record<CatchUpKind, LampTone> = { waiting: "ask", finished: "green", failed: "red" };

function PartKey({
  part,
  short,
  onOpen,
}: {
  part: CatchUpPart;
  short: boolean;
  onOpen: (kind: CatchUpKind) => void;
}): ReactElement {
  const { t } = useTranslation();
  const handlePress = useCallback(() => onOpen(part.kind), [onOpen, part.kind]);
  const words = catchUpPartWords(part, t);
  return (
    <PressHighlight
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel={words}
      testID={`board-catch-up-${part.kind}`}
      style={styles.part}
      highlightStyle={styles.partPressed}
    >
      <Lamp on tone={TONE[part.kind]} small />
      <Text style={styles.partText}>{short ? part.count : words}</Text>
    </PressHighlight>
  );
}

export function CatchUpLine({
  counts,
  short = false,
  onOpen,
}: {
  counts: CatchUpCounts;
  short?: boolean;
  onOpen: (kind: CatchUpKind) => void;
}): ReactElement {
  const { t } = useTranslation();
  const idle = useIdleWords("board.idle");
  const parts = catchUpParts(counts);
  if (parts.length === 0) {
    if (short || idle === null) return <View />;
    return (
      <View style={styles.line} testID="board-catch-up" accessibilityLabel={idle}>
        <Lamp on={false} small />
        <Text style={[styles.partText, styles.idleText]}>{idle}</Text>
      </View>
    );
  }
  return (
    <View
      style={[styles.line, short ? styles.lineShort : null]}
      testID="board-catch-up"
      accessibilityLabel={catchUpWords(parts, t)}
    >
      {parts.map((part, index) => (
        <View key={part.kind} style={styles.partWrap}>
          {index > 0 && !short ? <Text style={styles.dot}>·</Text> : null}
          <PartKey part={part} short={short} onOpen={onOpen} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  line: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    minHeight: 44,
    columnGap: 2,
  },
  lineShort: {
    flexWrap: "nowrap",
    overflow: "hidden",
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
    fontSize: boardText(theme, 14),
    fontWeight: "600",
  },
  idleText: {
    color: "#c9c9d2",
    fontWeight: "400",
    paddingLeft: 8,
  },
  dot: {
    color: BOARD.muted,
    fontSize: boardText(theme, 16),
  },
}));
