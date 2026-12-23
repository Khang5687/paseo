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
import { chatLabel } from "@/needs-you/model";
import { TodoRunCard, useTodoRunScope } from "@/needs-you/owner-todos";
import { TodoSkipPanel, useTodoSkip } from "@/needs-you/skip-todo";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { recordTap } from "@/usage-store/taps";
import { BOARD } from "./board-colors";
import { Key } from "./keycap";
import { Engraved, HostChip, Lamp, Panel } from "./parts";
import { commandPreview, type BoardTodo } from "./todos";

// The To do block on the rail and the run it opens in the big area (docs/control-board.md).
// Run opens the chat's own Run card in the big area; its finish reports the run to the chat, so a
// clean run ticks the row off on every device and a failed one stays with its exit code.

/** The to-do and command the big area runs, by key, so the view follows the live row. */
export interface TodoRunFocus {
  key: string;
  label: string;
}

function FailedLine({ todo }: { todo: BoardTodo }): ReactElement | null {
  const { t } = useTranslation();
  if (!todo.failed) return null;
  return (
    <Text style={styles.failed} testID={`board-todo-failed-${todo.row.todo.id}`}>
      {t("needsYou.todos.ranFailed", { command: todo.failed.label, code: todo.failed.exitCode })}
    </Text>
  );
}

function DoneKey({ todo }: { todo: BoardTodo }): ReactElement {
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
      tone="dark"
      disabled={!client || marking}
      onPress={handleDone}
      testID={`board-todo-done-${todoId}`}
    />
  );
}

function RunKey({
  todo,
  label,
  alone,
  onRun,
}: {
  todo: BoardTodo;
  label: string;
  alone: boolean;
  onRun: (focus: TodoRunFocus) => void;
}): ReactElement {
  const { t } = useTranslation();
  const handlePress = useCallback(
    () => onRun({ key: todo.row.key, label }),
    [label, onRun, todo.row.key],
  );
  return (
    <Key
      label={alone ? t("codeRun.run") : label}
      small
      lamp="on"
      onPress={handlePress}
      style={styles.runKey}
      accessibilityLabel={t("needsYou.todos.runLabel", { command: label })}
      testID={`board-todo-run-${todo.row.todo.id}-${label}`}
    />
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
  const panel = useRef<View>(null);
  const revealPanel = useCallback(() => {
    if (panel.current) reveal(panel.current);
  }, [reveal]);
  const first = todo.commands[0];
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
              {chatLabel(todo.row)}
            </Text>
          </View>
          {first ? (
            <Text style={styles.command} numberOfLines={1}>
              {`${first.command.label}  ${commandPreview(first.command.code)}`}
            </Text>
          ) : null}
          <FailedLine todo={todo} />
        </View>
        <View style={styles.rowKeys}>
          {todo.commands.map((entry) => (
            <RunKey
              key={entry.command.label}
              todo={todo}
              label={entry.command.label}
              alone={todo.commands.length === 1}
              onRun={onRun}
            />
          ))}
          {skip.available ? (
            <Key
              label={t("needsYou.todos.skip")}
              small
              tone="dark"
              disabled={skip.disabled}
              onPress={skip.toggle}
              accessibilityLabel={t("needsYou.todos.skipLabel", { commands: skip.labels })}
              testID={`board-todo-skip-${todo.row.todo.id}`}
            />
          ) : null}
          <DoneKey todo={todo} />
        </View>
      </View>
      {skip.available && skip.open ? (
        // In the app's own theme, for the same reason as the Run card in TodoRunView.
        <View ref={panel} onLayout={revealPanel} collapsable={false}>
          <TodoSkipPanel skip={skip} testID="board-todo-skip-panel" />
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
  const rows = todos.map((todo) => (
    <TodoRow
      key={todo.row.key}
      todo={todo}
      hostLabel={hostLabels.get(todo.row.serverId) ?? todo.row.serverId}
      onRun={onRun}
      reveal={reveal}
    />
  ));
  return (
    <Panel style={[styles.block, style]} testID="board-todos">
      <View style={styles.blockHead}>
        <Engraved>{t("board.toDo")}</Engraved>
        <Text style={styles.blockCount}>{todos.length}</Text>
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
  const entry = todo.commands.find((command) => command.command.label === label);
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
    boxShadow: "inset 0 1px 3px rgba(0,0,0,0.7)",
  },
  rowMain: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  rowText: {
    flex: 1,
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
  command: {
    color: BOARD.tagText,
    fontFamily: theme.fontFamily.mono,
    fontSize: 12,
  },
  failed: {
    color: BOARD.red,
    fontSize: 12.5,
    fontWeight: "700",
  },
  rowKeys: {
    alignItems: "stretch",
    gap: 6,
  },
  runKey: {
    minWidth: 84,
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
