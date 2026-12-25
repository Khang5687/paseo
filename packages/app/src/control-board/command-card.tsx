import { useCallback, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { CodeRunScope } from "@/code-run/scope";
import { sentenceCase, todoSentence, type CommandStep } from "@/needs-you/command-steps";
import { useTodoRunScope } from "@/needs-you/owner-todos";
import { useTodoSkip } from "@/needs-you/skip-todo";
import { StepCode, StepMark, StepMeta, StepTitle } from "@/needs-you/todo-step";
import { BOARD } from "./board-colors";
import { Key } from "./keycap";
import { BoardSkipPanel } from "./skip-panel";
import { DoneKey, FailedLine, SkipKey, type TodoRunFocus } from "./todo-block";
import { commandPreview, type BigTodo } from "./todos";
import { boardText } from "./text-size";

// A to-do of the chat in the big area, for a chat that waits only on commands: the item's own
// words when they add something, then what each command does (docs/control-board.md, "Act where the
// wait is").

interface CardProps {
  phone: boolean;
  /** Null while the chat already shows beside the card. */
  onOpenChat: (() => void) | null;
  onRun: (focus: TodoRunFocus) => void;
}

export function CommandCard({ big, ...card }: CardProps & { big: BigTodo }): ReactElement {
  const { todo, lit } = big;
  const { row, steps } = todo;
  const { phone } = card;
  const scope = useTodoRunScope(row);
  const skip = useTodoSkip(row);
  const skipping = skip.available && skip.open;
  // Skip takes the place of the steps, so then only the sentence says what he skips.
  const sentence = skipping ? sentenceCase(row.todo.text) : todoSentence(row.todo, steps);
  return (
    <View
      style={[styles.card, phone ? styles.cardPhone : null]}
      testID={`board-big-todo-${row.todo.id}`}
    >
      {sentence ? (
        <Text style={[styles.sentence, phone ? styles.sentencePhone : null]}>{sentence}</Text>
      ) : null}
      <FailedLine todo={todo} />
      {skipping ? (
        // In place of the steps, so it opens in sight and not under the card.
        <BoardSkipPanel skip={skip} testID="board-big-skip-panel" />
      ) : (
        steps.map((step, index) => (
          <CardStep
            key={step.command.label}
            {...card}
            big={big}
            step={step}
            number={steps.length > 1 ? index + 1 : null}
            lit={step.command.label === lit}
            scope={scope}
          />
        ))
      )}
      <View style={styles.keys}>
        <SkipKey skip={skip} testID={`board-big-skip-${row.todo.id}`} />
        {skipping ? null : <DoneKey todo={todo} testID={`board-big-done-${row.todo.id}`} />}
      </View>
    </View>
  );
}

function CardStep({
  big: { todo },
  step,
  number,
  lit,
  scope,
  phone,
  onOpenChat,
  onRun,
}: CardProps & {
  big: BigTodo;
  step: CommandStep;
  /** Null when the item names one command. */
  number: number | null;
  lit: boolean;
  scope: CodeRunScope;
}): ReactElement {
  const { t } = useTranslation();
  const [showsCode, setShowsCode] = useState(false);
  const toggleCode = useCallback(() => setShowsCode((value) => !value), []);
  const { label, code } = step.command;
  const { key } = todo.row;
  const handleRun = useCallback(() => onRun({ key, label }), [key, label, onRun]);
  const said = step.title.kind === "said";
  const failed = todo.failed?.label === label;
  // With no words from the agent, the way to find out what it does is the lit key and Run is not.
  let explain: ReactElement | null = null;
  if (lit && !said && onOpenChat) {
    explain = (
      <Key
        label={t("board.openChat")}
        tone="lit"
        onPress={onOpenChat}
        testID={`board-big-explain-${label}`}
      />
    );
  } else if (lit && !said) {
    explain = (
      <Key
        label={t(showsCode ? "needsYou.todos.hideCommand" : "needsYou.todos.showCommand")}
        tone="lit"
        onPress={toggleCode}
        testID={`board-big-explain-${label}`}
      />
    );
  }
  return (
    <View style={styles.step}>
      {number === null ? null : (
        <StepMark number={number} ran={step.ran} style={styles.number} checkColor={BOARD.green} />
      )}
      <View style={styles.stepMain}>
        <View style={styles.stepRow}>
          <View style={styles.stepText}>
            <StepTitle
              step={step}
              style={[
                styles.title,
                phone ? styles.titlePhone : null,
                step.ran ? styles.titleRan : null,
              ]}
            />
            <StepMeta step={step} scope={scope} style={styles.meta} />
            {said || showsCode ? null : (
              <Text style={styles.code} numberOfLines={1}>
                {commandPreview(code)}
              </Text>
            )}
          </View>
          <View style={[styles.keys, styles.stepKeys]}>
            {explain}
            {step.run ? (
              <Key
                label={failed ? t("board.runAgain", { command: label }) : t("codeRun.run")}
                tone={lit && said ? "lit" : "plain"}
                small={!lit}
                onPress={handleRun}
                style={styles.run}
                accessibilityLabel={
                  failed ? undefined : t("needsYou.todos.runLabel", { command: label })
                }
                testID={`board-big-run-${label}`}
              />
            ) : null}
          </View>
        </View>
        {showsCode ? (
          <StepCode code={code} style={styles.shownCode} testID={`board-big-code-${label}`} />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Tight: on an iPad held upright a long sentence and its step share about 230 points.
  card: {
    gap: 10,
    paddingHorizontal: 6,
  },
  cardPhone: {
    paddingHorizontal: 2,
  },
  sentence: {
    color: BOARD.cardBody,
    fontSize: boardText(theme, 16),
    lineHeight: boardText(theme, 22),
  },
  sentencePhone: {
    fontSize: boardText(theme, 15.5),
    lineHeight: boardText(theme, 22),
  },
  step: {
    flexDirection: "row",
    gap: 8,
  },
  stepMain: {
    flex: 1,
    minWidth: 0,
    gap: 8,
  },
  // The keys go under the text when it would get less than its basis beside them.
  stepRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-start",
    columnGap: 14,
    rowGap: 8,
  },
  stepText: {
    flexGrow: 9999,
    flexShrink: 1,
    flexBasis: 220,
    minWidth: 220,
    gap: 3,
  },
  number: {
    color: BOARD.muted,
    fontSize: boardText(theme, 17),
    lineHeight: boardText(theme, 26),
    paddingTop: 0,
  },
  title: {
    color: "#ffffff",
    fontSize: boardText(theme, 20),
    fontWeight: "600",
    lineHeight: boardText(theme, 26),
  },
  titlePhone: {
    fontSize: boardText(theme, 17),
    lineHeight: boardText(theme, 23),
  },
  titleRan: {
    color: BOARD.muted,
  },
  meta: {
    color: BOARD.muted,
    fontSize: boardText(theme, 13.5),
  },
  code: {
    color: BOARD.tagText,
    fontFamily: theme.fontFamily.mono,
    fontSize: boardText(theme, 13),
  },
  shownCode: {
    backgroundColor: BOARD.window,
    color: BOARD.text,
  },
  keys: {
    flexDirection: "row",
    flexWrap: "wrap",
    maxWidth: "100%",
    columnGap: 10,
    rowGap: 6,
  },
  // Grows by a hair, like the buttons of `needs-you/owner-todos.tsx`.
  stepKeys: {
    flexGrow: 1,
  },
  run: {
    minWidth: 110,
  },
}));
