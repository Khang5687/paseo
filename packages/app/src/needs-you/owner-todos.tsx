import { useCallback, useMemo, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import Check from "lucide-react-native/icons/check";
import Play from "lucide-react-native/icons/play";
import SkipForward from "lucide-react-native/icons/skip-forward";
import { CodeRunCard } from "@/code-run/card";
import { hashCode } from "@/code-run/command";
import { useCodeRunTarget } from "@/code-run/fence";
import { codeRunKey, type CodeRunScope } from "@/code-run/scope";
import { useCodeRunStore } from "@/code-run/store";
import { targetServerId } from "@/code-run/target";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useToast } from "@/contexts/toast-context";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { revealChatDrawerTerminal } from "@/terminal-drawer/reveal";
import { recordTap } from "@/usage-store/taps";
import { chatLabel, type OwnerTodoRow } from "./model";
import { TodoSkipPanel, todoButtonStyles, useTodoSkip } from "./skip-todo";
import { runnableCommands, type RunnableCommand } from "./todo-runs";

/**
 * "Your to-dos" on Needs you (owner decisions Q277, Q278): the owner's own items from the end of
 * every chat, under the questions. Run opens the chat's Run card for a command the item names;
 * Skip leaves that command out and Done ticks the item off, both on every device, and both tell
 * the chat. See docs/owner-todos.md.
 */
export function OwnerTodosSection({ rows }: { rows: readonly OwnerTodoRow[] }): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.section} testID="needs-you-todos">
      <Text style={styles.header}>{t("needsYou.todos.title", { count: rows.length })}</Text>
      {rows.map((row) => (
        <OwnerTodoRowView key={row.key} row={row} />
      ))}
    </View>
  );
}

/**
 * One to-do with its Run buttons, Skip and Done. On Needs you the text opens its chat and names it;
 * in the chat's own "Waiting on you" panel (`inChat`) the chat is already open, so it shows the
 * text alone.
 */
export function OwnerTodoRowView({
  row,
  inChat = false,
}: {
  row: OwnerTodoRow;
  inChat?: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const ids = inChat ? "chat-todo" : "needs-you-todo";
  const toast = useToast();
  const client = useHostRuntimeClient(row.serverId);
  const [running, setRunning] = useState<string | null>(null);
  const [marking, setMarking] = useState(false);
  const commands = useMemo(() => runnableCommands(row.todo.commands), [row.todo.commands]);
  const { serverId, workspaceId, agentId } = row;

  const handleOpen = useCallback(() => {
    navigateToWorkspace({ serverId, workspaceId });
  }, [serverId, workspaceId]);
  const closeRun = useCallback(() => setRunning(null), []);

  const handleDone = useCallback(() => {
    if (!client) return;
    recordTap("todo_done");
    setMarking(true);
    client
      .markAgentTodoDone({ agentId, todoId: row.todo.id })
      .then((accepted) =>
        accepted ? toast.show(t("needsYou.todos.doneToast")) : toast.show(t("needsYou.todos.gone")),
      )
      .catch(() => toast.error(t("needsYou.todos.doneFailed")))
      .finally(() => setMarking(false));
  }, [agentId, client, row.todo.id, t, toast]);

  const skip = useTodoSkip(row);

  // A Run card stays open under its row; one with a run already started opens by itself.
  const scope = useTodoRunScope(row);

  const body = (
    <>
      <Text style={styles.itemText} numberOfLines={4}>
        {row.todo.text}
      </Text>
      {inChat ? null : (
        <Text style={styles.itemChat} numberOfLines={1}>
          {chatLabel(row)}
        </Text>
      )}
      {row.todo.lastRun ? (
        <Text style={styles.itemFailed} testID={`${ids}-failed-${row.todo.id}`}>
          {t("needsYou.todos.ranFailed", {
            command: row.todo.lastRun.label,
            code: row.todo.lastRun.exitCode,
          })}
        </Text>
      ) : null}
    </>
  );

  return (
    <View style={styles.item} testID={`${ids}-${row.todo.id}`}>
      <View style={styles.row}>
        {inChat ? (
          <View style={styles.text}>{body}</View>
        ) : (
          <PressHighlight
            accessibilityRole="button"
            onPress={handleOpen}
            style={styles.text}
            highlightStyle={styles.textPressed}
            testID={`${ids}-open-${row.todo.id}`}
          >
            {body}
          </PressHighlight>
        )}
        <View style={styles.actions}>
          {commands.map(({ command }) => (
            <TodoRunButton
              key={command.label}
              testID={`${ids}-run-${row.todo.id}-${command.label}`}
              label={command.label}
              alone={commands.length === 1}
              running={running === command.label}
              onRun={setRunning}
            />
          ))}
          {skip.available ? (
            <Button
              variant="outline"
              size="sm"
              leftIcon={SkipForward}
              disabled={skip.disabled}
              onPress={skip.toggle}
              accessibilityLabel={t("needsYou.todos.skipLabel", { commands: skip.labels })}
              aria-expanded={skip.open}
              style={todoButtonStyles.button}
              testID={`${ids}-skip-${row.todo.id}`}
            >
              {t("needsYou.todos.skip")}
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            leftIcon={Check}
            loading={marking}
            disabled={!client}
            onPress={handleDone}
            style={todoButtonStyles.button}
            testID={`${ids}-done-${row.todo.id}`}
          >
            {t("needsYou.todos.done")}
          </Button>
        </View>
      </View>
      {skip.available && skip.open ? (
        <TodoSkipPanel skip={skip} testID={`${ids}-skip-panel`} />
      ) : null}
      {commands.map((entry) => (
        <TodoRunCard
          key={entry.command.label}
          scope={scope}
          entry={entry}
          open={running === entry.command.label}
          onClose={closeRun}
        />
      ))}
    </View>
  );
}

function TodoRunButton({
  testID,
  label,
  alone,
  running,
  onRun,
}: {
  testID: string;
  label: string;
  /** The item names one command: the button reads "Run"; with several, each reads its label. */
  alone: boolean;
  running: boolean;
  onRun: (label: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const handlePress = useCallback(() => onRun(label), [label, onRun]);
  return (
    <Button
      variant="secondary"
      size="sm"
      leftIcon={Play}
      disabled={running}
      onPress={handlePress}
      style={todoButtonStyles.button}
      accessibilityLabel={t("needsYou.todos.runLabel", { command: label })}
      testID={testID}
    >
      {alone ? t("codeRun.run") : label}
    </Button>
  );
}

/**
 * Where a to-do's Run card runs and reports: the chat's own scope, so the run is the one the
 * chat's Run button would start and its end is reported to the chat. The board uses it too.
 */
export function useTodoRunScope(row: OwnerTodoRow): CodeRunScope {
  const { serverId, workspaceId, agentId, cwd } = row;
  const todoId = row.todo.id;
  return useMemo<CodeRunScope>(
    () => ({
      serverId,
      agentId,
      workspaceId,
      cwd,
      messageKey: `todo:${todoId}`,
      openTerminal: (input) => {
        // A run in the chat's own workspace lives in its terminal drawer: open the chat on it.
        if (revealChatDrawerTerminal({ ...input, agentId })) {
          navigateToWorkspace({ serverId: input.serverId, workspaceId: input.workspaceId });
          return;
        }
        navigateToWorkspace({
          serverId: input.serverId,
          workspaceId: input.workspaceId,
          target: { kind: "terminal", terminalId: input.terminalId },
        });
      },
    }),
    [agentId, cwd, serverId, todoId, workspaceId],
  );
}

export function TodoRunCard({
  scope,
  entry,
  open,
  onClose,
}: {
  scope: CodeRunScope;
  entry: RunnableCommand;
  open: boolean;
  onClose: () => void;
}): ReactElement | null {
  const target = useCodeRunTarget(scope, entry.request);
  const runKey = codeRunKey(targetServerId(target) ?? "", scope, hashCode(entry.command.code));
  const hasRun = useCodeRunStore(
    (state) => state.records[runKey] !== undefined || state.live[runKey] !== undefined,
  );
  if (!open && !hasRun) return null;
  return (
    <CodeRunCard
      runKey={runKey}
      target={target}
      openTerminal={scope.openTerminal}
      chat={scope}
      command={entry.shell}
      onClose={onClose}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  section: {
    gap: theme.spacing[2],
  },
  header: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  item: {
    gap: theme.spacing[2],
  },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  // The buttons go under the text when it would get less than this beside them.
  text: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 200,
    minWidth: 0,
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    marginHorizontal: -theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  textPressed: {
    backgroundColor: theme.colors.surface2,
  },
  itemText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  itemChat: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  itemFailed: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1],
  },
}));
