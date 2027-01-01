import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { formatRunDuration } from "@getpaseo/protocol/command-run";
import type { CommandEnd } from "@getpaseo/protocol/run-tells/schemas";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { textLine } from "@/styles/text-line";
import { CopyOutputButton, outputLineHeight } from "./copy-output-button";
import { OutputActions } from "./output-actions";

/** `Failed, exit 3, 6s`: how the command of a `command_ended` notice ended (docs/run-tells.md). */
export function commandEndLabel(end: CommandEnd, t: TFunction): string {
  const took =
    end.durationSeconds === undefined ? "" : `, ${formatRunDuration(end.durationSeconds)}`;
  switch (end.outcome) {
    case "ended":
      return `${t("codeRun.tell.end.ended")}${took}`;
    case "failed":
      return `${t("codeRun.tell.end.failed", { code: end.exitCode })}${took}`;
    case "stopped":
      return t("codeRun.tell.end.stopped");
    case "unstarted":
      return t("codeRun.tell.end.unstarted");
    default:
      return t("codeRun.tell.end.lost");
  }
}

/** The opened notice: how it ended, the command, and the end of what it printed. */
export function CommandEndDetail({ end }: { end: CommandEnd }) {
  const { t } = useTranslation();
  const { summary, command, output } = end;
  return (
    <View style={styles.detail} testID="command-end">
      <Text selectable style={styles.summary}>
        {summary}
      </Text>
      {command === undefined ? null : (
        <View style={styles.box}>
          <Text selectable style={styles.code} dataSet={CODE_SURFACE_DATASET}>
            {command}
          </Text>
        </View>
      )}
      {output === undefined ? null : (
        <View style={styles.output}>
          <Text style={styles.title}>
            {t("codeRun.tell.lastLines", { count: output.split("\n").length })}
          </Text>
          <View style={styles.box}>
            <Text selectable style={styles.outputCode} dataSet={CODE_SURFACE_DATASET}>
              {output}
            </Text>
            <CopyOutputButton output={output} />
          </View>
          <OutputActions output={output} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => {
  const code = {
    padding: theme.spacing[2],
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    lineHeight: outputLineHeight(theme),
    overflowWrap: "anywhere",
  } as const;
  return {
    detail: {
      gap: theme.spacing[3],
      padding: theme.spacing[3],
    },
    summary: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.base,
      lineHeight: textLine(theme, 22),
      overflowWrap: "anywhere",
    },
    output: {
      gap: theme.spacing[1],
    },
    title: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
    },
    box: {
      borderWidth: theme.borderWidth[1],
      borderColor: theme.colors.border,
      borderRadius: theme.borderRadius.md,
      backgroundColor: theme.colors.surface1,
    },
    code,
    // Room for the copy button.
    outputCode: {
      ...code,
      paddingRight: theme.spacing[8],
    },
  };
});
