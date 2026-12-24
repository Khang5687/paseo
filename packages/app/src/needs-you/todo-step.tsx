import type { ReactElement } from "react";
import { Text, View, type StyleProp, type TextStyle } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AgentOwnerTodo } from "@getpaseo/protocol/messages";
import Check from "lucide-react-native/icons/check";
import { useCodeRunTarget } from "@/code-run/fence";
import type { CodeRunScope } from "@/code-run/scope";
import type { CodeRunTarget } from "@/code-run/target";
import { useHosts } from "@/runtime/host-runtime";
import type { CommandStep } from "./command-steps";
import type { RunnableCommand } from "./todo-runs";

const RanCheck = withUnistyles(Check, (theme) => ({ color: theme.colors.statusSuccess }));

/** What the command does. `style` is for a screen with its own colours, here and below. */
export function StepTitle({
  step,
  style,
}: {
  step: CommandStep;
  style?: StyleProp<TextStyle>;
}): ReactElement {
  const { t } = useTranslation();
  let text = t("needsYou.todos.unsaid");
  if (step.title.kind === "said") text = step.title.text;
  if (step.title.kind === "unknown") text = step.command.label;
  return <Text style={[styles.title, style]}>{text}</Text>;
}

/** The small line: its C-number, the machine it runs on, and whether it asks for his password. */
export function StepMeta({
  step,
  scope,
  style,
}: {
  step: CommandStep;
  scope: CodeRunScope;
  style?: StyleProp<TextStyle>;
}): ReactElement {
  if (step.run) return <RunStepMeta step={step} run={step.run} scope={scope} style={style} />;
  return <Text style={[styles.meta, style]}>{step.command.label}</Text>;
}

function RunStepMeta({
  step,
  run,
  scope,
  style,
}: {
  step: CommandStep;
  run: RunnableCommand;
  scope: CodeRunScope;
  style: StyleProp<TextStyle>;
}): ReactElement {
  const { t } = useTranslation();
  const host = useTargetHostLabel(useCodeRunTarget(scope, run.request));
  const parts = [step.command.label, t("needsYou.todos.runsOn", { host })];
  if (step.needsPassword) parts.push(t("needsYou.todos.needsPassword"));
  return <Text style={[styles.meta, style]}>{parts.join(" · ")}</Text>;
}

function useTargetHostLabel(target: CodeRunTarget): string {
  const hosts = useHosts();
  if (target.kind === "unknownHost") return target.name;
  if (target.kind !== "ready") return target.hostLabel;
  const { serverId } = target.place;
  return hosts.find((host) => host.serverId === serverId)?.label ?? serverId;
}

/** "Skipped C21", on an item whose other job is still open. */
export function SkippedCommands({
  todo,
  style,
}: {
  todo: AgentOwnerTodo;
  style?: StyleProp<TextStyle>;
}): ReactElement | null {
  const { t } = useTranslation();
  if (!todo.skipped?.length) return null;
  return (
    <Text style={[styles.meta, style]}>
      {t("needsYou.todos.skipped", { commands: todo.skipped.join(", ") })}
    </Text>
  );
}

/** "1." before a step, a tick once it ran. */
export function StepMark({
  number,
  ran,
  style,
  checkColor,
}: {
  number: number;
  ran: boolean;
  style?: StyleProp<TextStyle>;
  checkColor?: string;
}): ReactElement {
  const { t } = useTranslation();
  if (!ran) return <Text style={[styles.mark, styles.number, style]}>{`${number}.`}</Text>;
  return (
    <View
      style={styles.mark}
      accessible
      accessibilityRole="image"
      accessibilityLabel={t("needsYou.todos.done")}
    >
      {checkColor ? <Check size={16} color={checkColor} /> : <RanCheck size={16} />}
    </View>
  );
}

/** The command itself, to read before he decides. */
export function StepCode({
  code,
  style,
  testID,
}: {
  code: string;
  style?: StyleProp<TextStyle>;
  testID: string;
}): ReactElement {
  return (
    <Text style={[styles.code, style]} selectable testID={testID}>
      {code}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  // Level with the title, which sits this far down in its press area.
  mark: {
    // Wider with big text, so the dot stays beside its number.
    minWidth: 20,
    flexShrink: 0,
    paddingTop: theme.spacing[1],
  },
  number: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  code: {
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
  },
}));
