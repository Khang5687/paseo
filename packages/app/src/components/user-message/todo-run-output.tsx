import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import type { TodoRunMessage } from "@getpaseo/protocol/owner-todo-commands";
import { useDisclosureHold } from "@/agent-stream/disclosure";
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
 * A `ran C19, exit 0` message with the end of the run's output (`formatTodoRunMessage`). The
 * output starts folded to one line; a tap opens it. Open state lives in the per-agent message
 * expansion store, so it survives the row remounting.
 */
export function TodoRunOutput({ itemId, run }: { itemId: string; run: TodoRunMessage }) {
  const { t } = useTranslation();
  const { expanded, toggle } = useUserMessageExpanded(itemId);
  const hold = useDisclosureHold();
  const handlePress = useCallback(() => hold(toggle), [hold, toggle]);
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  const output = useMemo(() => run.lines.join("\n"), [run.lines]);
  return (
    <View style={styles.container}>
      <Button
        variant="ghost"
        size="sm"
        accessibilityState={accessibilityState}
        onPress={handlePress}
        style={styles.header}
        textStyle={styles.headerText}
        trailing={expanded ? OPEN_ICON : CLOSED_ICON}
        testID="todo-run-output-toggle"
      >
        {`ran ${run.label}, exit ${run.exitCode} · ${t("codeRun.todoRunLines", { count: run.lines.length })}`}
      </Button>
      {expanded ? (
        <>
          <View style={styles.outputBox}>
            <Text selectable style={styles.output} testID="todo-run-output">
              {output}
            </Text>
          </View>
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

const styles = StyleSheet.create((theme) => ({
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
  headerText: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.content,
    fontWeight: theme.fontWeight.normal,
  },
  outputBox: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
  },
  output: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    lineHeight: Math.round(theme.fontSize.code * 1.45),
    color: theme.colors.foreground,
    padding: theme.spacing[2],
    ...(isWeb ? { overflowWrap: "anywhere" as const, whiteSpace: "pre-wrap" as const } : {}),
  },
  log: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    ...(isWeb ? { overflowWrap: "anywhere" as const } : {}),
  },
}));
