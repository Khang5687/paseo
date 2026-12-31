import { hashCode } from "@getpaseo/protocol/command-run";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import Check from "lucide-react-native/icons/check";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Play from "lucide-react-native/icons/play";
import SkipForward from "lucide-react-native/icons/skip-forward";
import { CodeRunCard } from "@/code-run/card";
import { useCodeRunTarget } from "@/code-run/fence";
import { codeRunKey } from "@/code-run/run-key";
import type { CodeRunScope } from "@/code-run/scope";
import { useCodeRunStore } from "@/code-run/store";
import { targetServerId } from "@/code-run/target";
import { useAdoptHostRun } from "@/code-run/use-host-run";
import { Button } from "@/components/ui/button";
import { bySizing, TOUCH_TARGET } from "@/components/ui/control-geometry";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useToast } from "@/contexts/toast-context";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { revealChatDrawerTerminal } from "@/terminal-drawer/reveal";
import { recordTap } from "@/usage-store/taps";
import { commandSteps, leadsWithOwnJob, todoSentence, type CommandStep } from "./command-steps";
import { chatLabel, splitOldTodos, type OwnerTodoRow } from "./model";
import { openChatFromCard } from "./open";
import { TodoSkipPanel, todoButtonStyles, useTodoSkip } from "./skip-todo";
import type { RunnableCommand } from "./todo-runs";
import { SkippedCommands, StepCode, StepMark, StepMeta, StepTitle } from "./todo-step";

const OlderChevron = withUnistyles(ChevronRight, (theme) => ({
  color: theme.colors.foregroundMuted,
}));

/**
 * "Your to-dos" on Needs you (owner decisions Q277, Q278): the owner's own items from the end of
 * every chat, under the questions. Run opens the chat's Run card for a command the item names;
 * Skip leaves that command out and Done ticks the item off, both on every device, and both tell
 * the chat. See docs/owner-todos.md.
 */
export function OwnerTodosSection({ rows }: { rows: readonly OwnerTodoRow[] }): ReactElement {
  const { t } = useTranslation();
  const { current, old } = useMemo(() => splitOldTodos(rows), [rows]);
  return (
    <View style={styles.section} testID="needs-you-todos">
      {current.length > 0 ? (
        <Text style={styles.header}>{t("needsYou.todos.title", { count: current.length })}</Text>
      ) : null}
      {current.map((row) => (
        <OwnerTodoRowView key={row.key} row={row} />
      ))}
      {old.length > 0 ? <OldTodos rows={old} /> : null}
    </View>
  );
}

/**
 * To-dos no reply has listed for 7 days (owner decision Q643): one closed line, since an old
 * command can be wrong by now. Open, they work as before.
 */
function OldTodos({ rows }: { rows: readonly OwnerTodoRow[] }): ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((value) => !value), []);
  return (
    <>
      <PressHighlight
        style={styles.older}
        highlightStyle={styles.textPressed}
        onPress={toggle}
        accessibilityRole="button"
        aria-expanded={open}
        testID="needs-you-old-todos"
      >
        <View style={open ? styles.olderIconOpen : null}>
          <OlderChevron size={16} />
        </View>
        <Text style={styles.olderText}>{t("needsYou.todos.older", { total: rows.length })}</Text>
      </PressHighlight>
      {open ? rows.map((row) => <OwnerTodoRowView key={row.key} row={row} />) : null}
    </>
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** How old an old to-do is, for its "9 days old". */
export function daysSinceListed(todo: OwnerTodoRow["todo"]): number {
  return Math.floor((Date.now() - Date.parse(todo.lastListedAt ?? todo.listedAt)) / DAY_MS);
}

/**
 * One to-do with its Run buttons, Skip and Done. An item with one command leads with what that
 * command does; one with several, or with a job of its own beside the command, lists them as steps
 * under its own words. On Needs you the text opens its chat and names it; in the chat's own "Waiting
 * on you" panel (`inChat`) the chat is already open, so it shows the text alone.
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
  const [marking, setMarking] = useState(false);
  const steps = useMemo(() => commandSteps(row.todo.commands), [row.todo.commands]);
  const only = steps.length === 1 && !leadsWithOwnJob(row.todo.text, steps) ? steps[0] : null;
  const titled = only !== null && only.title.kind !== "unknown";
  const sentence = todoSentence(row.todo, steps);
  const { serverId, workspaceId, agentId } = row;

  const handleOpen = useCallback(() => {
    openChatFromCard({ serverId, workspaceId });
  }, [serverId, workspaceId]);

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

  const scope = useTodoRunScope(row);
  const onlyStep = useStep({ step: only, scope, ids, todoId: row.todo.id, inChat, handleOpen });

  const body = (
    <>
      {titled ? <StepTitle step={only} /> : <Text style={styles.itemText}>{sentence}</Text>}
      {only ? <StepMeta step={only} scope={scope} /> : null}
      {titled && sentence ? <Text style={styles.itemSmall}>{sentence}</Text> : null}
      <SkippedCommands todo={row.todo} />
      {inChat ? null : (
        <Text style={styles.itemSmall} numberOfLines={1}>
          {row.todo.old
            ? `${t("needsYou.todos.daysOld", { total: daysSinceListed(row.todo) })} · ${chatLabel(row)}`
            : chatLabel(row)}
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
      <View style={inChat ? styles.stack : styles.row}>
        {inChat ? (
          <View style={styles.stackText}>{body}</View>
        ) : (
          <PressHighlight
            accessibilityRole="button"
            onPress={handleOpen}
            style={styles.rowText}
            highlightStyle={styles.textPressed}
            testID={`${ids}-open-${row.todo.id}`}
          >
            {body}
          </PressHighlight>
        )}
        <View style={styles.actions}>
          {onlyStep.buttons}
          {skip.available ? (
            <Button
              variant="ghost"
              size="sm"
              leftIcon={SkipForward}
              disabled={skip.disabled}
              onPress={skip.toggle}
              accessibilityLabel={skip.label}
              aria-expanded={skip.open}
              style={todoButtonStyles.button}
              textStyle={todoButtonStyles.quietLabel}
              testID={`${ids}-skip-${row.todo.id}`}
            >
              {t("needsYou.todos.skip")}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            leftIcon={Check}
            loading={marking}
            disabled={!client}
            onPress={handleDone}
            style={todoButtonStyles.button}
            textStyle={todoButtonStyles.quietLabel}
            testID={`${ids}-done-${row.todo.id}`}
          >
            {t("needsYou.todos.done")}
          </Button>
        </View>
      </View>
      {skip.available && skip.open ? (
        <TodoSkipPanel skip={skip} testID={`${ids}-skip-panel`} />
      ) : null}
      {only
        ? onlyStep.card
        : steps.map((step, index) => (
            <TodoStepView
              key={step.command.label}
              step={step}
              number={steps.length > 1 ? index + 1 : null}
              scope={scope}
              ids={ids}
              todoId={row.todo.id}
              inChat={inChat}
              handleOpen={handleOpen}
            />
          ))}
    </View>
  );
}

interface StepInput {
  step: CommandStep | null;
  scope: CodeRunScope;
  /** The row's test ID prefix. */
  ids: string;
  todoId: string;
  inChat: boolean;
  handleOpen: () => void;
}

/** A command under the item's own words, with its own Run. */
function TodoStepView({
  number,
  ...input
}: StepInput & {
  step: CommandStep;
  /** Null when the item names one command. */
  number: number | null;
}): ReactElement {
  const { step, scope, ids, todoId, inChat } = input;
  const { buttons, card } = useStep(input);
  return (
    <View style={styles.item} testID={`${ids}-step-${todoId}-${step.command.label}`}>
      <View style={styles.step}>
        {number !== null || step.ran ? <StepMark number={number ?? 1} ran={step.ran} /> : null}
        <View style={[inChat ? styles.stack : styles.row, styles.stepRow]}>
          <View style={inChat ? styles.stackText : styles.rowText}>
            <StepTitle step={step} />
            <StepMeta step={step} scope={scope} />
          </View>
          <View style={styles.actions}>{buttons}</View>
        </View>
      </View>
      {/* Not indented: a phone's Run card needs the row's full width. */}
      {card}
    </View>
  );
}

/**
 * A step's buttons and what they open under it. Only the step to run next has a strong button, and
 * it is Run only when he can read what it does: with no words from the agent the way to find out
 * (Open chat, or Show command in the chat itself) is the strong one.
 */
function useStep({ step, scope, ids, todoId, inChat, handleOpen }: StepInput): {
  buttons: ReactElement | null;
  card: ReactElement | null;
} {
  const { t } = useTranslation();
  const [running, setRunning] = useState(false);
  const [showsCode, setShowsCode] = useState(false);
  const startRun = useCallback(() => setRunning(true), []);
  const closeRun = useCallback(() => setRunning(false), []);
  const toggleCode = useCallback(() => setShowsCode((value) => !value), []);
  if (!step) return { buttons: null, card: null };
  const { command, run, current } = step;
  const unsaid = step.title.kind === "unsaid";
  const key = `${todoId}-${command.label}`;
  let explain: ReactElement | null = null;
  if (unsaid && inChat) {
    explain = (
      <Button
        variant={current ? "default" : "outline"}
        size="sm"
        onPress={toggleCode}
        aria-expanded={showsCode}
        style={todoButtonStyles.button}
        testID={`${ids}-show-${key}`}
      >
        {t(showsCode ? "needsYou.todos.hideCommand" : "needsYou.todos.showCommand")}
      </Button>
    );
  } else if (unsaid && current) {
    explain = (
      <Button
        variant="default"
        size="sm"
        onPress={handleOpen}
        style={todoButtonStyles.button}
        testID={`${ids}-explain-${key}`}
      >
        {t("needsYou.openChat")}
      </Button>
    );
  }
  return {
    buttons: (
      <>
        {explain}
        {run ? (
          <Button
            variant={current && !unsaid ? "default" : "outline"}
            size="sm"
            leftIcon={Play}
            disabled={running}
            onPress={startRun}
            style={todoButtonStyles.button}
            accessibilityLabel={t("needsYou.todos.runLabel", { command: command.label })}
            testID={`${ids}-run-${key}`}
          >
            {t("codeRun.run")}
          </Button>
        ) : null}
      </>
    ),
    card: (
      <>
        {unsaid && showsCode ? (
          <StepCode code={command.code} testID={`${ids}-code-${key}`} />
        ) : null}
        {/* It stays open under its step; one with a run already started opens by itself. */}
        {run ? <TodoRunCard scope={scope} entry={run} open={running} onClose={closeRun} /> : null}
      </>
    ),
  };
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
          openChatFromCard({ serverId: input.serverId, workspaceId: input.workspaceId });
          return;
        }
        openChatFromCard({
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
  useAdoptHostRun(scope, runKey, entry.shell);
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
      tellMarked={entry.tell}
      onClose={onClose}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  section: {
    gap: theme.spacing[4],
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
  // The chat's panel is as big as what is in it. Measured with a row that wraps, an iPad made it too
  // short for the text, so here the buttons always stand under the text.
  stack: {
    gap: theme.spacing[1],
  },
  stackText: {
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[1],
  },
  // The buttons go under the text when it would get less than this beside them. A phone needs the
  // minWidth for it (docs/design.md, "Responsiveness").
  rowText: {
    flexGrow: 9999,
    flexShrink: 1,
    flexBasis: 280,
    minWidth: 280,
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    marginHorizontal: -theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  older: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: theme.spacing[1],
    minHeight: bySizing({ touch: TOUCH_TARGET, pointer: 28 }),
    paddingRight: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  olderIconOpen: {
    transform: [{ rotate: "90deg" }],
  },
  olderText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  textPressed: {
    backgroundColor: theme.colors.surface2,
  },
  itemText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  step: {
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  stepRow: {
    flex: 1,
    minWidth: 0,
  },
  itemSmall: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  itemFailed: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
  },
  // Never wider than the row, so with big text the buttons wrap instead of running off the screen.
  // The 1 to the text's 9999 is a hair of room: at exactly the buttons' width a rounding error in
  // Yoga puts the last one on a line of its own.
  actions: {
    flexGrow: 1,
    maxWidth: "100%",
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1],
  },
}));
