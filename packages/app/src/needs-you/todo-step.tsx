import type { ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import Check from "lucide-react-native/icons/check";
import { useCodeRunTarget } from "@/code-run/fence";
import type { CodeRunScope } from "@/code-run/scope";
import type { CodeRunTarget } from "@/code-run/target";
import { useHosts } from "@/runtime/host-runtime";
import type { CommandStep } from "./command-steps";
import type { RunnableCommand } from "./todo-runs";

const RanCheck = withUnistyles(Check, (theme) => ({ color: theme.colors.statusSuccess }));

/** What the command does, with its C-number small beside it. */
export function StepTitle({ step }: { step: CommandStep }): ReactElement {
  const { t } = useTranslation();
  const { label } = step.command;
  if (step.title.kind === "unknown") return <Text style={styles.title}>{label}</Text>;
  return (
    <Text style={styles.title}>
      {step.title.kind === "said" ? step.title.text : t("needsYou.todos.unsaid")}
      {/* No break between them: the number never starts a line alone. */}
      {"\u00a0\u00a0"}
      <Text style={styles.tag}>{label}</Text>
    </Text>
  );
}

/** The machine it runs on, and whether it asks for his password. */
export function StepMeta({
  step,
  run,
  scope,
  label,
}: {
  step: CommandStep;
  run: RunnableCommand;
  scope: CodeRunScope;
  /** The C-number, where no title carries it. */
  label?: string;
}): ReactElement {
  const { t } = useTranslation();
  const host = useTargetHostLabel(useCodeRunTarget(scope, run.request));
  const parts = [
    label,
    t("needsYou.todos.runsOn", { host }),
    step.needsPassword ? t("needsYou.todos.needsPassword") : null,
  ];
  return <Text style={styles.meta}>{parts.filter(Boolean).join(" · ")}</Text>;
}

function useTargetHostLabel(target: CodeRunTarget): string {
  const hosts = useHosts();
  if (target.kind === "unknownHost") return target.name;
  if (target.kind !== "ready") return target.hostLabel;
  const { serverId } = target.place;
  return hosts.find((host) => host.serverId === serverId)?.label ?? serverId;
}

/** "1." before a step, a tick once it ran. */
export function StepMark({ number, ran }: { number: number; ran: boolean }): ReactElement {
  const { t } = useTranslation();
  if (!ran) return <Text style={[styles.mark, styles.number]}>{`${number}.`}</Text>;
  return (
    <View
      style={styles.mark}
      accessible
      accessibilityRole="image"
      accessibilityLabel={t("needsYou.todos.done")}
    >
      <RanCheck size={16} />
    </View>
  );
}

/** The command itself, to read before he decides. */
export function StepCode({ code, testID }: { code: string; testID: string }): ReactElement {
  return (
    <Text style={styles.code} selectable testID={testID}>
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
  tag: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xs,
    fontWeight: theme.fontWeight.normal,
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  mark: {
    width: 20,
    paddingTop: 2,
  },
  number: {
    paddingTop: 0,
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
