import { useCallback, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { CodeRunScope } from "@/code-run/scope";
import { sentenceCase, todoSentence, type CommandStep } from "@/needs-you/command-steps";
import { daysSinceListed, useTodoRunScope } from "@/needs-you/owner-todos";
import { useTodoSkip } from "@/needs-you/skip-todo";
import { StepCode, StepMark, StepMeta, StepTitle } from "@/needs-you/todo-step";
import { BOARD } from "../board-colors";
import { Key } from "../keycap";
import { SkipField, SkipReasons } from "../skip-panel";
import { BoardRunCard, DoneKey, FailedLine, SkipKey, type TodoRunFocus } from "../todo-block";
import type { BoardTodo } from "../todos";
import { DockAsk, dockText } from "./dock-frame";
import { boardText } from "../text-size";

/** What the agent asks him to do himself: its commands as steps of one job, each with its Run. */
export function TodoDock({
  todo,
  waits,
  onRun,
  onSay,
}: {
  todo: BoardTodo;
  /** The chat waits on it; else it is only on his list. */
  waits: boolean;
  onRun: (focus: TodoRunFocus) => void;
  /** Sends the agent a line of his. */
  onSay: (text: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const { row, steps } = todo;
  const { id, text, old } = row.todo;
  const scope = useTodoRunScope(row);
  const skip = useTodoSkip(row);
  const skipping = skip.available && skip.open;
  // Skip takes the place of the steps, so then only the sentence says what he skips.
  const sentence = skipping ? sentenceCase(text) : todoSentence(row.todo, steps);
  const next = steps.find((step) => step.current);
  // With no words from the agent he first finds out what it does, so Run is not the lit key.
  const unsaid = waits && next && next.title.kind !== "said" ? next.command.label : null;
  const handleAskWhat = useCallback(() => {
    if (unsaid) onSay(t("board.wide.whatDoes", { command: unsaid }));
  }, [onSay, t, unsaid]);
  const handleAskFresh = useCallback(
    () => onSay(t("board.wide.askFreshMessage", { text })),
    [onSay, t, text],
  );

  let keys: ReactElement;
  if (skipping) {
    keys = (
      <>
        <View style={styles.skipField}>
          <SkipField skip={skip} testID="board-big-skip-panel" />
        </View>
        <SkipKey skip={skip} testID={`board-big-skip-${id}`} />
      </>
    );
  } else {
    keys = (
      <>
        {unsaid ? (
          <Key
            label={t("board.wide.askWhat")}
            tone="lit"
            onPress={handleAskWhat}
            testID={`board-big-explain-${unsaid}`}
          />
        ) : null}
        <SkipKey skip={skip} small={false} testID={`board-big-skip-${id}`} />
        <DoneKey
          todo={todo}
          label={t("board.wide.didItMyself")}
          small={false}
          testID={`board-big-done-${id}`}
        />
        {old ? (
          <Key
            label={t("board.wide.askFresh")}
            onPress={handleAskFresh}
            testID={`board-big-ask-fresh-${id}`}
          />
        ) : null}
      </>
    );
  }
  return (
    <DockAsk keys={keys} keysWrap={!skipping} testID={`board-big-todo-${id}`}>
      {old ? (
        <Text style={styles.old}>
          {t("needsYou.todos.daysOld", { total: daysSinceListed(row.todo) })}
        </Text>
      ) : null}
      {sentence ? (
        <Text style={steps.length > 0 ? dockText.body : dockText.title}>{sentence}</Text>
      ) : null}
      <FailedLine todo={todo} />
      {skipping ? (
        // In place of the steps, so it opens in sight and not under them.
        <View style={styles.skip} testID="board-big-skip-panel">
          <Text style={dockText.title}>{skip.title}</Text>
          <SkipReasons skip={skip} testID="board-big-skip-panel" />
        </View>
      ) : (
        steps.map((step, index) => (
          <DockStep
            key={step.command.label}
            todo={todo}
            step={step}
            number={steps.length > 1 ? index + 1 : null}
            lit={waits && !old && step === next}
            scope={scope}
            onRun={onRun}
          />
        ))
      )}
    </DockAsk>
  );
}

function DockStep({
  todo,
  step,
  number,
  lit,
  scope,
  onRun,
}: {
  todo: BoardTodo;
  step: CommandStep;
  /** Null when the item names one command. */
  number: number | null;
  /** The one to run next. */
  lit: boolean;
  scope: CodeRunScope;
  onRun: (focus: TodoRunFocus) => void;
}): ReactElement {
  const { t } = useTranslation();
  const { label, code } = step.command;
  const { key } = todo.row;
  const handleRun = useCallback(() => onRun({ key, label }), [key, label, onRun]);
  const said = step.title.kind === "said";
  const failed = todo.failed?.label === label;
  return (
    <View style={styles.step}>
      {number === null ? null : (
        <StepMark number={number} ran={step.ran} style={styles.number} checkColor={BOARD.green} />
      )}
      <View style={styles.stepText}>
        <StepTitle step={step} style={[styles.title, step.ran ? styles.titleRan : null]} />
        <StepMeta step={step} scope={scope} style={styles.meta} />
        {said || step.ran ? null : (
          <StepCode code={code} style={styles.code} testID={`board-big-code-${label}`} />
        )}
      </View>
      {step.run ? (
        <Key
          label={failed ? t("board.runAgain", { command: label }) : t("codeRun.run")}
          tone={lit && said ? "lit" : "plain"}
          small={!lit}
          onPress={handleRun}
          style={styles.run}
          accessibilityLabel={failed ? undefined : t("needsYou.todos.runLabel", { command: label })}
          testID={`board-big-run-${label}`}
        />
      ) : null}
    </View>
  );
}

/** One command as it runs, with its output and what it asks. */
export function RunDock({
  todo,
  label,
  onClose,
}: {
  todo: BoardTodo;
  label: string;
  onClose: () => void;
}): ReactElement {
  return (
    <DockAsk keys={null} followsEnd testID={`board-todo-run-view-${todo.row.todo.id}`}>
      <Text style={dockText.body}>{todo.row.todo.text}</Text>
      <BoardRunCard todo={todo} label={label} onClose={onClose} />
    </DockAsk>
  );
}

const styles = StyleSheet.create((theme) => ({
  old: {
    color: BOARD.muted,
    fontSize: boardText(theme, 14),
    fontWeight: "600",
  },
  skip: {
    gap: 10,
    paddingBottom: 4,
  },
  skipField: {
    flex: 1,
    minWidth: 0,
  },
  step: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 4,
  },
  stepText: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  number: {
    alignSelf: "flex-start",
    color: BOARD.muted,
    fontSize: boardText(theme, 17),
    lineHeight: boardText(theme, 23),
    paddingTop: 0,
  },
  title: {
    color: "#ffffff",
    fontSize: boardText(theme, 17.5),
    lineHeight: boardText(theme, 23),
    fontWeight: "700",
  },
  titleRan: {
    color: BOARD.muted,
  },
  meta: {
    color: BOARD.muted,
    fontSize: boardText(theme, 13.5),
  },
  code: {
    backgroundColor: BOARD.window,
    color: BOARD.text,
  },
  run: {
    minWidth: 104,
  },
}));
