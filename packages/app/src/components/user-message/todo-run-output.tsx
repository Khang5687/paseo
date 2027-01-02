import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import type { TodoRunMessage } from "@getpaseo/protocol/owner-todo-commands";
import { useDisclosureHold } from "@/agent-stream/disclosure";
import { CopyOutputButton } from "@/code-run/copy-output-button";
import { OutputActions } from "@/code-run/output-actions";
import { runFailed, runTitle } from "@/code-run/run-title";
import { Button } from "@/components/ui/button";
import { isWeb } from "@/constants/platform";
import { useUserMessageExpanded } from "./expansion-context";

const OpenIcon = withUnistyles(ChevronDown, (theme) => ({ color: theme.colors.foregroundMuted }));
const ClosedIcon = withUnistyles(ChevronRight, (theme) => ({
  color: theme.colors.foregroundMuted,
}));
const OPEN_ICON = <OpenIcon size={14} />;
const CLOSED_ICON = <ClosedIcon size={14} />;

/**
 * One finished run in a sent message (`splitTodoRunResults`): `C41 · exit 0 · 4 lines`, red when
 * the run failed. The command (when it has no C-number), the output and the log's place start
 * folded; a tap opens them. Open state lives in the per-agent message expansion store under
 * `expansionId`, so it survives the row remounting.
 */
export function TodoRunOutput({ expansionId, run }: { expansionId: string; run: TodoRunMessage }) {
  const { t } = useTranslation();
  const { expanded, toggle } = useUserMessageExpanded(expansionId);
  const hold = useDisclosureHold();
  const handlePress = useCallback(() => hold(toggle), [hold, toggle]);
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  const output = useMemo(() => run.lines.join("\n"), [run.lines]);
  const failed = runFailed(run);
  const title = runTitle(run, t);
  if (run.command === undefined && run.lines.length === 0 && !run.log) {
    return (
      <Text
        style={failed ? styles.failedHeaderText : styles.headerText}
        testID="todo-run-output-toggle"
      >
        {title}
      </Text>
    );
  }
  return (
    <View style={styles.container}>
      <Button
        variant="ghost"
        size="sm"
        accessibilityState={accessibilityState}
        onPress={handlePress}
        style={styles.header}
        textStyle={failed ? styles.failedHeaderText : styles.headerText}
        trailing={expanded ? OPEN_ICON : CLOSED_ICON}
        testID="todo-run-output-toggle"
      >
        {`${title} · ${t("codeRun.todoRunLines", { count: run.lines.length })}`}
      </Button>
      {expanded ? (
        <>
          {run.command === undefined ? null : (
            <Text selectable style={styles.command} testID="todo-run-command">
              {run.command}
            </Text>
          )}
          {run.lines.length > 0 ? (
            <>
              <View style={styles.outputBox}>
                <Text selectable style={styles.output} testID="todo-run-output">
                  {output}
                </Text>
                <CopyOutputButton output={output} />
              </View>
              <OutputActions output={output} />
            </>
          ) : null}
          {run.log ? (
            <Text selectable style={styles.log}>
              {t("codeRun.todoRunLog", { host: run.log.host, path: run.log.path })}
            </Text>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => {
  const headerText = {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.content,
    fontWeight: theme.fontWeight.normal,
  } as const;
  const code = {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    lineHeight: Math.round(theme.fontSize.code * 1.45),
    color: theme.colors.foreground,
    ...(isWeb ? { overflowWrap: "anywhere" as const, whiteSpace: "pre-wrap" as const } : {}),
  };
  return {
    container: {
      gap: theme.spacing[2],
      minWidth: 0,
    },
    // Sits on the bubble's text rail, like show more.
    header: {
      alignSelf: "flex-start",
      paddingHorizontal: 0,
      minHeight: 0,
      borderWidth: 0,
    },
    headerText,
    failedHeaderText: { ...headerText, color: theme.colors.statusDanger },
    outputBox: {
      backgroundColor: theme.colors.surface2,
      borderRadius: theme.borderRadius.md,
    },
    command: code,
    output: {
      ...code,
      padding: theme.spacing[2],
      // Room for the copy button.
      paddingRight: theme.spacing[8],
    },
    log: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
      ...(isWeb ? { overflowWrap: "anywhere" as const } : {}),
    },
  };
});
