import { useCallback, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { CommandStep } from "@/needs-you/command-steps";
import { chatLabel } from "@/needs-you/model";
import { daysSinceListed, TodoRunCard, useTodoRunScope } from "@/needs-you/owner-todos";
import { useTodoSkip, type TodoSkip } from "@/needs-you/skip-todo";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { recordTap } from "@/usage-store/taps";
import { BOARD } from "./board-colors";
import { Key } from "./keycap";
import { Engraved, HostChip, Lamp, Panel } from "./parts";
import { BoardSkipPanel } from "./skip-panel";
import { commandPreview, type BoardTodo } from "./todos";

// The To do block on the rail and the run it opens in the big area (docs/control-board.md).
// Run opens the chat's own Run card in the big area; its finish reports the run to the chat, so a
// clean run ticks the row off on every device and a failed one stays with its exit code.

/** The to-do and command the big area runs, by key, so the view follows the live row. */
export interface TodoRunFocus {
  key: string;
  label: string;
}

/** "C35 ran, exit 1", until it runs clean. */
export function FailedLine({ todo }: { todo: BoardTodo }): ReactElement | null {
  const { t } = useTranslation();
  if (!todo.failed) return null;
  return (
    <Text style={styles.failed} testID={`board-todo-failed-${todo.row.todo.id}`}>
      {t("needsYou.todos.ranFailed", { command: todo.failed.label, code: todo.failed.exitCode })}
    </Text>
  );
}

export function DoneKey({
  todo,
  style,
  testID,
}: {
  todo: BoardTodo;
  style?: StyleProp<ViewStyle>;
  testID: string;
}): ReactElement {
  const { t } = useTranslation();
  const toast = useToast();
  const client = useHostRuntimeClient(todo.row.serverId);
  const [marking, setMarking] = useState(false);
  const { agentId } = todo.row;
  const todoId = todo.row.todo.id;
  const handleDone = useCallback(() => {
    if (!client) return;
    recordTap("todo_done");
    setMarking(true);
    client
      .markAgentTodoDone({ agentId, todoId })
      .then((accepted) =>
        accepted ? toast.show(t("needsYou.todos.doneToast")) : toast.show(t("needsYou.todos.gone")),
      )
      .catch(() => toast.error(t("needsYou.todos.doneFailed")))
      .finally(() => setMarking(false));
  }, [agentId, client, t, toast, todoId]);
  return (
    <Key
      label={t("needsYou.todos.done")}
      small
      tone={client ? "plain" : "dark"}
      disabled={!client || marking}
      onPress={handleDone}
      style={style}
      testID={testID}
    />
  );
}

/** Opens the "Skip C4?" panel, then cancels it; nothing on an item that cannot be skipped. */
export function SkipKey({
  skip,
  style,
  testID,
}: {
  skip: TodoSkip;
  style?: StyleProp<ViewStyle>;
  testID: string;
}): ReactElement | null {
  const { t } = useTranslation();
  if (!skip.available) return null;
  return (
    <Key
      label={t(skip.open ? "common.actions.cancel" : "needsYou.todos.skip")}
      small
      tone={skip.disabled ? "dark" : "plain"}
      disabled={skip.disabled}
      onPress={skip.toggle}
      style={style}
      accessibilityLabel={
        skip.open ? undefined : t("needsYou.todos.skipLabel", { commands: skip.labels })
      }
      testID={testID}
    />
  );
}

/** The step to run next is lit, once the agent said what it does. An old one may be wrong by now. */
function RunKey({
  todo,
  step,
  onRun,
}: {
  todo: BoardTodo;
  step: CommandStep;
  onRun: (focus: TodoRunFocus) => void;
}): ReactElement {
  const { t } = useTranslation();
  const { label } = step.command;
  const lit = step.current && step.title.kind === "said" && !todo.row.todo.old;
  const text = step.current ? t("board.runCommand", { command: label }) : label;
  const handlePress = useCallback(
    () => onRun({ key: todo.row.key, label }),
    [label, onRun, todo.row.key],
  );
  return (
    <Key
      label={todo.steps.length === 1 ? t("codeRun.run") : text}
      small
      tone={lit ? "lit" : "plain"}
      onPress={handlePress}
      style={styles.rowKey}
      accessibilityLabel={t("needsYou.todos.runLabel", { command: label })}
      testID={`board-todo-run-${todo.row.todo.id}-${label}`}
    />
  );
}

/** What the next command does; the command itself when the agent did not say. */
function NextStepLine({ step }: { step: CommandStep }): ReactElement {
  const { command, title } = step;
  if (title.kind === "said") {
    return (
      <Text style={styles.nextStep} numberOfLines={1}>
        {`${command.label} · ${title.text}`}
      </Text>
    );
  }
  return (
    <Text style={[styles.nextStep, styles.command]} numberOfLines={1}>
      {`${command.label}  ${commandPreview(command.code)}`}
    </Text>
  );
}

function TodoRow({
  todo,
  hostLabel,
  onRun,
  reveal,
}: {
  todo: BoardTodo;
  hostLabel: string;
  onRun: (focus: TodoRunFocus) => void;
  /** Scrolls the block to what a row opened under itself. */
  reveal: (opened: View) => void;
}): ReactElement {
  const { t } = useTranslation();
  const skip = useTodoSkip(todo.row);
  const skipping = skip.available && skip.open;
  const panel = useRef<View>(null);
  const revealPanel = useCallback(() => {
    if (panel.current) reveal(panel.current);
  }, [reveal]);
  const next = todo.steps.find((step) => step.current) ?? todo.steps.find((step) => step.run);
  const chat = chatLabel(todo.row);
  return (
    <View style={styles.row} testID={`board-todo-row-${todo.row.todo.id}`}>
      <View style={styles.rowMain}>
        <View style={styles.rowText}>
          <Text style={styles.rowTitle} numberOfLines={2}>
            {todo.row.todo.text}
          </Text>
          <View style={styles.rowSub}>
            <HostChip label={hostLabel} small />
            <Text style={styles.rowChat} numberOfLines={1}>
              {todo.row.todo.old
                ? `${t("needsYou.todos.daysOld", { total: daysSinceListed(todo.row.todo) })} · ${chat}`
                : chat}
            </Text>
          </View>
          {next ? <NextStepLine step={next} /> : null}
          <FailedLine todo={todo} />
        </View>
        <View style={styles.rowKeys}>
          {todo.steps.map((step) =>
            step.run ? (
              <RunKey key={step.command.label} todo={todo} step={step} onRun={onRun} />
            ) : null,
          )}
          <SkipKey
            skip={skip}
            style={styles.rowKey}
            testID={`board-todo-skip-${todo.row.todo.id}`}
          />
          {skipping ? null : (
            <DoneKey
              todo={todo}
              style={styles.rowKey}
              testID={`board-todo-done-${todo.row.todo.id}`}
            />
          )}
        </View>
      </View>
      {skipping ? (
        <View ref={panel} onLayout={revealPanel} collapsable={false}>
          <BoardSkipPanel skip={skip} testID="board-todo-skip-panel" />
        </View>
      ) : null}
    </View>
  );
}

/**
 * The block's rows in their own scroll. The block can be shorter than one open row (820 px wide),
 * so what a row opens is scrolled in, or the key that opened it seems to do nothing.
 */
function useRevealScroll(): {
  reveal: (opened: View) => void;
  scrollRows: (rows: ReactNode) => ReactElement;
} {
  const scroll = useRef<ScrollView>(null);
  const content = useRef<View>(null);
  const offset = useRef(0);
  const height = useRef(0);
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    height.current = event.nativeEvent.layout.height;
  }, []);
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = event.nativeEvent.contentOffset.y;
  }, []);
  const reveal = useCallback((opened: View) => {
    if (!content.current) return;
    opened.measureLayout(content.current, (_x, top, _width, openedHeight) => {
      const bottom = top + openedHeight;
      if (bottom <= offset.current + height.current) return;
      // Its top wins when it is taller than the block.
      scroll.current?.scrollTo({ y: Math.min(top, bottom - height.current), animated: false });
    });
  }, []);
  const scrollRows = (rows: ReactNode) => (
    <ScrollView
      ref={scroll}
      style={styles.blockScroll}
      onLayout={handleLayout}
      onScroll={handleScroll}
      scrollEventThrottle={16}
      keyboardShouldPersistTaps="handled"
    >
      <View ref={content} style={styles.blockRows} collapsable={false}>
        {rows}
      </View>
    </ScrollView>
  );
  return { reveal, scrollRows };
}

/** To-dos no reply has listed for 7 days (docs/owner-todos.md, "Old asks"): closed until he opens it. */
function OlderTodos({
  count,
  reveal,
  children,
}: {
  count: number;
  reveal: (opened: View) => void;
  children: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const rows = useRef<View>(null);
  const shown = useRef(false);
  const toggle = useCallback(() => {
    shown.current = false;
    setOpen((value) => !value);
  }, []);
  // Once per opening: a row that grows later scrolls to what it opened itself.
  const showRows = useCallback(() => {
    if (shown.current || !rows.current) return;
    shown.current = true;
    reveal(rows.current);
  }, [reveal]);
  return (
    <>
      <PressHighlight
        style={styles.older}
        highlightStyle={styles.olderPressed}
        onPress={toggle}
        accessibilityRole="button"
        aria-expanded={open}
        testID="board-old-todos"
      >
        <Text style={[styles.olderArrow, open ? styles.olderArrowOpen : null]}>›</Text>
        <Text style={styles.olderText}>{t("needsYou.todos.older", { total: count })}</Text>
      </PressHighlight>
      {open ? (
        <View ref={rows} onLayout={showRows} style={styles.blockRows} collapsable={false}>
          {children}
        </View>
      ) : null}
    </>
  );
}

export function TodoBlock({
  todos,
  hostLabels,
  onRun,
  scrolls,
  style,
}: {
  todos: readonly BoardTodo[];
  hostLabels: ReadonlyMap<string, string>;
  onRun: (focus: TodoRunFocus) => void;
  scrolls: boolean;
  style?: StyleProp<ViewStyle>;
}): ReactElement | null {
  const { t } = useTranslation();
  const { reveal, scrollRows } = useRevealScroll();
  if (todos.length === 0) return null;
  const list = (listed: readonly BoardTodo[]) =>
    listed.map((todo) => (
      <TodoRow
        key={todo.row.key}
        todo={todo}
        hostLabel={hostLabels.get(todo.row.serverId) ?? todo.row.serverId}
        onRun={onRun}
        reveal={reveal}
      />
    ));
  const current = todos.filter((todo) => !todo.row.todo.old);
  const old = todos.filter((todo) => todo.row.todo.old);
  const rows = (
    <>
      {list(current)}
      {old.length > 0 ? (
        <OlderTodos count={old.length} reveal={reveal}>
          {list(old)}
        </OlderTodos>
      ) : null}
    </>
  );
  return (
    <Panel style={[styles.block, style]} testID="board-todos">
      <View style={styles.blockHead}>
        <Engraved>{t("board.toDo")}</Engraved>
        <Text style={styles.blockCount}>{current.length}</Text>
      </View>
      {scrolls ? scrollRows(rows) : <View style={styles.blockRows}>{rows}</View>}
    </Panel>
  );
}

/** The big area while a to-do's command runs: the to-do, then the chat's Run card. */
export function TodoRunView({
  todo,
  label,
  hostLabel,
  phone,
  onClose,
}: {
  todo: BoardTodo;
  label: string;
  hostLabel: string;
  phone: boolean;
  onClose: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const scope = useTodoRunScope(todo.row);
  const entry = todo.steps.find((step) => step.command.label === label)?.run;
  // In the app's own theme, not a dark ScopedTheme: on web a scoped theme reaches only what renders
  // with its parent, and the card re-renders alone as output streams, so half of it would switch.
  // Its own app-theme surface, so the card reads as it does in the chat on either theme.
  const card = entry ? (
    <View style={styles.cardSurface}>
      <TodoRunCard scope={scope} entry={entry} open onClose={onClose} />
    </View>
  ) : null;
  return (
    <View style={phone ? null : styles.flex} testID={`board-todo-run-view-${todo.row.todo.id}`}>
      <View style={styles.head}>
        <View style={styles.headText}>
          <View style={styles.headLabel}>
            <Lamp on />
            <Engraved>{t("board.toDoRun", { command: label })}</Engraved>
          </View>
          <Text style={[styles.headTitle, phone ? styles.headTitlePhone : null]}>
            {todo.row.todo.text}
          </Text>
          <View style={styles.rowSub}>
            <HostChip label={hostLabel} />
            <Text style={styles.headChat} numberOfLines={1}>
              {chatLabel(todo.row)}
            </Text>
          </View>
          <FailedLine todo={todo} />
        </View>
        <Key label={t("board.close")} small onPress={onClose} testID="board-todo-run-close" />
      </View>
      {phone ? (
        <View style={styles.cardPhone}>{card}</View>
      ) : (
        <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
          {card}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  flex: {
    flex: 1,
    minHeight: 0,
  },
  block: {
    gap: 6,
    paddingTop: 8,
    paddingHorizontal: 12,
    paddingBottom: 10,
  },
  blockHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    height: 16,
  },
  blockCount: {
    color: "#e6e6ee",
    fontFamily: theme.fontFamily.mono,
    fontSize: 12,
  },
  blockScroll: {
    flexShrink: 1,
    minHeight: 0,
  },
  blockRows: {
    gap: 6,
  },
  row: {
    justifyContent: "center",
    gap: 10,
    minHeight: 64,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BOARD.rowBorder,
    backgroundColor: BOARD.row,
    trialShadow: "inset 0 1px 3px rgba(0,0,0,0.7)",
  },
  // The keys stand beside the text where they leave it room, else under it in one line.
  rowMain: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 10,
    rowGap: 8,
  },
  rowText: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 170,
    minWidth: 0,
    gap: 4,
  },
  rowTitle: {
    color: BOARD.text,
    fontSize: 14.5,
    fontWeight: "500",
  },
  rowSub: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
  },
  rowChat: {
    flexShrink: 1,
    color: BOARD.muted,
    fontSize: 12,
  },
  nextStep: {
    color: BOARD.tagText,
    fontSize: 12.5,
  },
  command: {
    fontFamily: theme.fontFamily.mono,
    fontSize: 12,
  },
  failed: {
    color: BOARD.red,
    fontSize: 12.5,
    fontWeight: "700",
  },
  rowKeys: {
    flexDirection: "row",
    flexWrap: "wrap",
    maxWidth: "100%",
    columnGap: 6,
    rowGap: 4,
  },
  // Narrow, so three commands, Skip and Done stay in one line on the side of an iPad.
  rowKey: {
    minWidth: 44,
    paddingHorizontal: 10,
  },
  older: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
  },
  olderPressed: {
    backgroundColor: BOARD.row,
  },
  olderArrow: {
    color: BOARD.muted,
    fontSize: 18,
  },
  olderArrowOpen: {
    transform: [{ rotate: "90deg" }],
  },
  olderText: {
    color: BOARD.muted,
    fontSize: 13.5,
  },
  head: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 14,
  },
  headText: {
    flex: 1,
    minWidth: 0,
    gap: 8,
    paddingLeft: 6,
  },
  headLabel: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  headTitle: {
    color: "#ffffff",
    fontSize: 20,
    fontWeight: "600",
    lineHeight: 27,
  },
  headTitlePhone: {
    fontSize: 16.5,
    lineHeight: 22,
  },
  headChat: {
    flexShrink: 1,
    color: BOARD.muted,
    fontSize: 13,
  },
  body: {
    flex: 1,
    minHeight: 0,
    marginTop: 14,
  },
  bodyContent: {
    paddingHorizontal: 4,
    paddingBottom: 8,
  },
  cardPhone: {
    marginTop: 12,
  },
  cardSurface: {
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface0,
  },
}));
