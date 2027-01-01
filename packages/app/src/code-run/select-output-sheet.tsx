import { memo, useCallback, useMemo, useState } from "react";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import {
  AdaptiveModalSheet,
  FULL_SHEET_SNAP_POINTS,
  SheetHeaderSubtitle,
} from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { bySizing } from "@/components/ui/control-geometry";
import { ScrollView } from "@/components/ui/scroll-view";
import { useFollowOutput } from "@/components/ui/use-follow-output";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { outputLineHeight } from "./copy-output-button";
import { useCopied } from "./use-copied";
import { useTextTap } from "./use-text-tap";

const TOUCH_ROW = 44;
const POINTER_ROW = 24;

interface OutputLineText {
  /** Where the line starts in the output. */
  start: number;
  text: string;
}

function pickableLines(output: string): OutputLineText[] {
  const lines: OutputLineText[] = [];
  let start = 0;
  for (const text of output.split("\n")) {
    if (text.trim() !== "") lines.push({ start, text });
    start += text.length + 1;
  }
  return lines;
}

/**
 * A command's output, opened to take a piece of it: a tap picks a whole line, so a long token needs
 * no grips, and a hold selects words in the line with the phone's own grips.
 */
export function SelectOutputSheet({ output, onClose }: { output: string; onClose: () => void }) {
  const { t } = useTranslation();
  const lines = useMemo(() => pickableLines(output), [output]);
  const [picked, setPicked] = useState<OutputLineText | null>(null);
  const pick = useCallback(
    (line: OutputLineText) => setPicked((current) => (current === line ? null : line)),
    [],
  );
  const all = useCopied();
  const one = useCopied();
  const copyAll = useCallback(() => all.copy(output), [all, output]);
  const copyLine = useCallback(() => {
    if (picked) void one.copy(picked.text.trim());
  }, [one, picked]);
  const openAtEnd = useFollowOutput();
  const header = useMemo(
    () => ({
      title: t("codeRun.selectText"),
      subtitle: <SheetHeaderSubtitle text={t("codeRun.selectHint")} />,
    }),
    [t],
  );
  return (
    <AdaptiveModalSheet
      visible
      header={header}
      onClose={onClose}
      snapPoints={FULL_SHEET_SNAP_POINTS}
      bodyMovesSheet={false}
      scrollable={false}
      desktopHeight="80%"
      desktopMaxWidth={640}
      testID="code-run-select-sheet"
      footer={
        <>
          <Button
            variant="secondary"
            onPress={copyAll}
            style={styles.action}
            testID="code-run-select-copy-all"
          >
            {all.copied ? t("codeRun.copied") : t("codeRun.copyAll")}
          </Button>
          <Button
            variant="default"
            disabled={picked === null}
            onPress={copyLine}
            style={styles.action}
            testID="code-run-select-copy-line"
          >
            {one.copied ? t("codeRun.copied") : t("codeRun.copyLine")}
          </Button>
        </>
      }
    >
      <ScrollView {...openAtEnd} style={styles.scroll} opensAnywhere>
        {lines.map((line) => (
          <OutputLine key={line.start} line={line} picked={line === picked} onPick={pick} />
        ))}
      </ScrollView>
    </AdaptiveModalSheet>
  );
}

const OutputLine = memo(function OutputLine({
  line,
  picked,
  onPick,
}: {
  line: OutputLineText;
  picked: boolean;
  onPick: (line: OutputLineText) => void;
}) {
  const press = useTextTap(useCallback(() => onPick(line), [line, onPick]));
  return (
    <Text
      {...press}
      selectable
      suppressHighlighting
      accessibilityRole="button"
      aria-selected={picked}
      dataSet={CODE_SURFACE_DATASET}
      style={[styles.line, picked ? styles.picked : null]}
      testID="code-run-select-line"
    >
      {line.text}
    </Text>
  );
});

const styles = StyleSheet.create((theme) => {
  const lineHeight = outputLineHeight(theme);
  return {
    scroll: {
      flex: 1,
      minHeight: 0,
    },
    // One line of text is as tall as a finger needs; a wrapped one is taller.
    line: {
      paddingHorizontal: theme.spacing[2],
      paddingVertical: bySizing({
        touch: Math.max(0, (TOUCH_ROW - lineHeight) / 2),
        pointer: Math.max(0, (POINTER_ROW - lineHeight) / 2),
      }),
      borderRadius: theme.borderRadius.md,
      color: theme.colors.foreground,
      fontFamily: theme.fontFamily.mono,
      fontSize: theme.fontSize.code,
      lineHeight,
      overflowWrap: "anywhere",
      whiteSpace: "pre-wrap",
    },
    picked: {
      backgroundColor: theme.colors.surface3,
    },
    action: {
      flex: 1,
      paddingHorizontal: theme.spacing[2],
    },
  };
});
