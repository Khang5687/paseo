import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import * as Clipboard from "expo-clipboard";
import { Text, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import { ScopedTheme, StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { FormTextInput } from "@/components/ui/form-field";
import { useIsCompactFormFactor } from "@/constants/layout";
import { questionKey } from "@/needs-you/model";
import { isQuestionAnswered } from "@/questions/answer-message";
import { saveQuestionAnswer } from "@/questions/answer-store";
import { afterTyping, useAnswerField } from "./answer-typing";
import { BOARD } from "./board-colors";
import type { ClosedQuestion } from "./closed-question";
import { Key } from "./keycap";
import { Lamp } from "./parts";
import {
  clearTypedIn,
  dropClosedQuestion,
  setClosedQuestionWords,
  setTypedIn,
  useBoardPlace,
} from "./place-store";

const NO_FILES: AgentQuestionAnswer["files"] = [];

/** The words the box shows when he is not typing: his own, never the agent's pick. */
function readBoxText(
  answer: AgentQuestionAnswer | undefined,
  closed: ClosedQuestion | undefined,
): string {
  if (closed) return closed.words;
  return answer && !answer.pick ? answer.text : "";
}

/**
 * The words in an answer box. While the cursor is in it nothing from another device replaces them;
 * once he leaves it, the words he typed there win over what came in, and a box he only looked at
 * shows it.
 */
function useAnswerWords({
  boxKey,
  shownText,
  closed,
  onKeepWords,
}: {
  /** `questionKey`. */
  boxKey: string;
  /** What the saved answer puts in the box. */
  shownText: string;
  /** The question closed while he typed in it: his words belong to the closed card. */
  closed: boolean;
  onKeepWords: (text: string) => void;
}) {
  // Uncontrolled field, rebuilt only when the answer changes on another device.
  const [fieldKey, setFieldKey] = useState(0);
  const words = useRef(shownText);
  const cursor = useRef<"away" | "in" | "typed">("away");
  useEffect(() => {
    if (cursor.current !== "away" || words.current === shownText) return;
    words.current = shownText;
    setFieldKey((key) => key + 1);
  }, [shownText]);
  useEffect(() => () => clearTypedIn(boxKey), [boxKey]);
  const enter = useCallback(() => {
    cursor.current = "in";
    setTypedIn({ key: boxKey, words: words.current });
  }, [boxKey]);
  const type = useCallback(
    (text: string) => {
      cursor.current = "typed";
      words.current = text;
      setTypedIn({ key: boxKey, words: text });
    },
    [boxKey],
  );
  const leave = useCallback(() => {
    const typed = cursor.current === "typed";
    cursor.current = "away";
    clearTypedIn(boxKey);
    if (closed || words.current === shownText) return;
    if (typed && words.current.trim()) {
      onKeepWords(words.current);
      return;
    }
    words.current = shownText;
    setFieldKey((key) => key + 1);
  }, [boxKey, closed, onKeepWords, shownText]);
  return { fieldKey, enter, type, leave };
}

/**
 * Whether the card stays open on its answer. Typing keeps it open until Set, Enter or the pick
 * key, as on Needs you. A pick that arrives from outside the card (All picks, another device)
 * folds it as its own pick key does, unless he is typing in it. Change opens it again.
 */
function useEditing(boxKey: string, answer: AgentQuestionAnswer | undefined) {
  const typing = useBoardPlace((state) => state.typedIn?.key === boxKey);
  const [editing, setEditing] = useState(!isQuestionAnswered(answer));
  const picked = answer?.pick === true;
  const [wasPicked, setWasPicked] = useState(picked);
  if (picked !== wasPicked) {
    setWasPicked(picked);
    if (picked && !typing) setEditing(false);
  }
  return [editing, setEditing] as const;
}

interface QuestionAnswerInput {
  serverId: string;
  agentId: string;
  question: AgentOpenQuestion;
  answer: AgentQuestionAnswer | undefined;
}

/**
 * Answering one open ❓ question: the pick, or the owner's own words. It writes the same half answer
 * Needs you and the chat's cards write, so all three agree. `onAnswered` runs after the pick key,
 * Set or Enter left an answer.
 */
export function useQuestionAnswer({
  serverId,
  agentId,
  question,
  answer,
  folds,
  onEnter,
  onAnswered,
}: QuestionAnswerInput & {
  /** The card folds once it has its answer; else its box is always there. */
  folds: boolean;
  /** The cursor is in the box. */
  onEnter?: () => void;
  onAnswered?: () => void;
}) {
  const answered = isQuestionAnswered(answer);
  const boxKey = questionKey(serverId, agentId, question.id);
  const [editing, setEditing] = useEditing(boxKey, answer);
  const folded = folds && answered && !editing;
  const field = useAnswerField(!folded);
  const files = answer?.files ?? NO_FILES;
  const closed = useBoardPlace((state) =>
    state.closedQuestions.find((entry) => entry.key === boxKey),
  );
  const save = useCallback(
    (next: Omit<AgentQuestionAnswer, "updatedAt">) =>
      saveQuestionAnswer({ serverId, agentId, questionId: question.id, answer: next }),
    [agentId, question.id, serverId],
  );
  const saveWords = useCallback(
    (text: string) => save({ pick: false, text, files }),
    [files, save],
  );
  const fieldText = readBoxText(answer, closed);
  const { fieldKey, enter, type, leave } = useAnswerWords({
    boxKey,
    shownText: fieldText,
    closed: closed !== undefined,
    onKeepWords: saveWords,
  });
  const { onFocus: enterField, onBlur: leaveField } = field;
  const handleFocus = useCallback(() => {
    enter();
    enterField();
    onEnter?.();
  }, [enter, enterField, onEnter]);
  // The words first: leaving the field runs the key he pressed, which can replace them.
  const handleBlur = useCallback(() => {
    leave();
    leaveField();
  }, [leave, leaveField]);
  const finish = useCallback(() => {
    setEditing(false);
    onAnswered?.();
  }, [onAnswered, setEditing]);
  const takePick = useCallback(
    () =>
      afterTyping(() => {
        save({ pick: true, text: "", files });
        finish();
      }),
    [files, finish, save],
  );
  const handleChangeText = useCallback(
    (text: string) => {
      type(text);
      if (closed) {
        setClosedQuestionWords(boxKey, text);
        return;
      }
      setEditing(true);
      saveWords(text);
    },
    [boxKey, closed, saveWords, setEditing, type],
  );
  const set = useCallback(() => {
    if (answered) {
      afterTyping(finish);
      return;
    }
    // Words left half-typed on another screen are a draft: Set finishes the ones he sees here.
    const { typedIn } = useBoardPlace.getState();
    const words = typedIn?.key === boxKey ? typedIn.words : fieldText;
    if (closed || !words.trim()) return;
    afterTyping(() => {
      saveWords(words);
      finish();
    });
  }, [answered, boxKey, closed, fieldText, finish, saveWords]);
  const change = useCallback(() => setEditing(true), [setEditing]);
  return {
    folded,
    boxKey,
    closed,
    tag: question.label ?? "?",
    testId: `board-question-${question.id}`,
    field,
    fieldKey,
    fieldText,
    onChangeText: handleChangeText,
    onFocus: handleFocus,
    onBlur: handleBlur,
    takePick,
    set,
    change,
  };
}

type QuestionAnswering = ReturnType<typeof useQuestionAnswer>;

/** The box for his own words. */
export function OwnWordsField({
  answering,
  placeholder,
  style,
}: {
  answering: QuestionAnswering;
  placeholder: string;
  style?: StyleProp<ViewStyle>;
}): ReactElement {
  const { t } = useTranslation();
  // The field takes the dark theme so its text, caret and placeholder read on the board. Android
  // otherwise covers a phone on its side with a typing page of its own.
  return (
    <ScopedTheme name="dark">
      <FormTextInput
        ref={answering.field.box}
        resetKey={answering.fieldKey}
        initialValue={answering.fieldText}
        onChangeText={answering.onChangeText}
        onSubmitEditing={answering.set}
        onFocus={answering.onFocus}
        onBlur={answering.onBlur}
        placeholder={placeholder}
        returnKeyType="done"
        disableFullscreenUI
        size="md"
        frameStyle={[styles.field, style]}
        inputStyle={styles.fieldText}
        accessibilityLabel={t("board.ownWordsFor", { label: answering.tag })}
        testID={`${answering.testId}-text`}
      />
    </ScopedTheme>
  );
}

/** Beside the box: Set, or what is left to do with a question that closed under his hands. */
export function SetKeys({
  answering,
  style,
}: {
  answering: QuestionAnswering;
  style?: StyleProp<ViewStyle>;
}): ReactElement {
  const { t } = useTranslation();
  const { closed, testId } = answering;
  if (closed) {
    return <ClosedKeys boxKey={answering.boxKey} words={closed.words} testId={testId} />;
  }
  return (
    <Key label={t("board.set")} onPress={answering.set} style={style} testID={`${testId}-set`} />
  );
}

/**
 * One open question on the phone's board: the agent's pick on a lit key, or the owner's own words.
 * An answered card folds to one green line with Change. Files stay on Needs you and the chat.
 */
export function BoardQuestionCard({
  low,
  onlyWords = false,
  ...input
}: QuestionAnswerInput & {
  /** On a phone on its side: a compact card with its keys on one row. */
  low?: boolean;
  /** Take pick leaves its place on the row to the box. */
  onlyWords?: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const isNarrow = useIsCompactFormFactor() && !low;
  const isCompact = isNarrow || low;
  const keyStyle = low ? styles.keyLow : null;
  const { question, answer } = input;
  const answering = useQuestionAnswer({ ...input, folds: true });
  const { tag, testId, field } = answering;

  if (answering.folded) {
    return (
      <FoldedCard
        question={question}
        answer={answer}
        tag={tag}
        testId={testId}
        onChange={answering.change}
      />
    );
  }

  return (
    <View
      ref={field.card}
      style={[styles.card, isCompact ? styles.cardCompact : null, low ? styles.cardLow : null]}
      testID={testId}
      collapsable={false}
    >
      <View style={styles.head}>
        <Text style={styles.tag}>{tag}</Text>
        <Text style={[styles.title, isCompact ? styles.titleCompact : null]}>{question.title}</Text>
      </View>
      {question.body ? (
        <Text style={[styles.body, isCompact ? styles.bodyCompact : null]}>{question.body}</Text>
      ) : null}
      <ClosedNote answering={answering} />
      {question.pick ? (
        <PickNote
          pick={question.pick}
          style={low ? styles.pickLow : styles.pick}
          textStyle={isCompact ? styles.bodyCompact : null}
        />
      ) : null}
      <View
        ref={field.row}
        style={[styles.answerRow, isCompact ? styles.answerRowCompact : null]}
        collapsable={false}
      >
        {question.pick && !onlyWords ? (
          <Key
            label={t("board.takePick")}
            tone="lit"
            onPress={answering.takePick}
            style={[keyStyle, isNarrow ? styles.takeNarrow : null]}
            testID={`${testId}-pick`}
          />
        ) : null}
        <OwnWordsField
          answering={answering}
          placeholder={t("board.ownWords")}
          style={isCompact ? styles.fieldCompact : null}
        />
        <SetKeys answering={answering} style={keyStyle} />
      </View>
    </View>
  );
}

/** What the agent would pick. */
export function PickNote({
  pick,
  style,
  textStyle,
}: {
  pick: string;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={[styles.pickNote, style]}>
      <Text style={styles.pickLabel}>{t("questions.myPick")}</Text>
      <Text style={[styles.pickText, textStyle]}>{pick}</Text>
    </View>
  );
}

/** The question closed on another device while he typed in it. */
export function ClosedNote({ answering }: { answering: QuestionAnswering }): ReactElement | null {
  const { t } = useTranslation();
  const { closed, testId } = answering;
  if (!closed) return null;
  return (
    <Text style={styles.closedNote} accessibilityRole="alert" testID={`${testId}-closed`}>
      {t(closed.words.trim() ? "board.closedElsewhereWords" : "board.closedElsewhere")}
    </Text>
  );
}

/** What is left to do with a question that closed under his hands: take his words along, or not. */
function ClosedKeys({
  boxKey,
  words,
  testId,
}: {
  boxKey: string;
  words: string;
  testId: string;
}): ReactElement {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<string | null>(null);
  const handleCopy = useCallback(() => {
    void Clipboard.setStringAsync(words).then(() => setCopied(words));
  }, [words]);
  const handleClose = useCallback(() => afterTyping(() => dropClosedQuestion(boxKey)), [boxKey]);
  return (
    <>
      {words.trim() ? (
        <Key
          label={t(copied === words ? "questions.copiedAnswers" : "board.copyWords")}
          tone="lit"
          onPress={handleCopy}
          testID={`${testId}-copy`}
        />
      ) : null}
      <Key label={t("board.close")} onPress={handleClose} testID={`${testId}-close`} />
    </>
  );
}

/** What he answered, in words; a pick he took stays the agent's words. */
export function useAnswerText(
  question: AgentOpenQuestion,
  answer: AgentQuestionAnswer | undefined,
): string {
  const { t } = useTranslation();
  if (!answer?.pick) return answer?.text ?? "";
  return question.pick ? t("questions.agentPick", { pick: question.pick }) : t("questions.yes");
}

/** An answered card folded to one green line, with Change to open it again. */
function FoldedCard({
  question,
  answer,
  tag,
  testId,
  onChange,
}: {
  question: AgentOpenQuestion;
  answer: AgentQuestionAnswer | undefined;
  tag: string;
  testId: string;
  onChange: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const answerText = useAnswerText(question, answer);
  return (
    <View style={[styles.card, styles.folded]} testID={`${testId}-answered`}>
      <Lamp on tone="green" />
      <Text style={[styles.tag, styles.tagAnswered]}>{tag}</Text>
      <View style={[styles.foldedText, isCompact ? styles.foldedTextCompact : null]}>
        <Text
          style={[styles.foldedTitle, isCompact ? styles.foldedTitleCompact : null]}
          numberOfLines={1}
        >
          {question.title}
        </Text>
        <Text
          style={[styles.foldedAnswer, isCompact ? styles.foldedAnswerCompact : null]}
          // One line on a phone holds only "Agent's pick:", not the pick.
          numberOfLines={isCompact ? 3 : 1}
        >
          {answerText}
        </Text>
      </View>
      <Key label={t("questions.change")} small onPress={onChange} testID={`${testId}-change`} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    backgroundColor: BOARD.card,
    borderWidth: 1,
    borderColor: BOARD.cardBorder,
    borderRadius: 14,
    paddingTop: 16,
    paddingHorizontal: 18,
    paddingBottom: 12,
  },
  cardCompact: {
    paddingTop: 12,
    paddingHorizontal: 12,
    paddingBottom: 8,
    borderRadius: 12,
  },
  cardLow: {
    paddingTop: 8,
  },
  folded: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 62,
    paddingTop: 6,
    paddingBottom: 2,
    paddingLeft: 16,
    paddingRight: 10,
    backgroundColor: BOARD.answeredFace,
    borderColor: BOARD.answeredBorder,
  },
  head: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  tag: {
    marginTop: 6,
    fontFamily: theme.fontFamily.mono,
    fontSize: 12.5,
    fontWeight: "700",
    color: BOARD.tagText,
    borderWidth: 1,
    borderColor: BOARD.tagBorder,
    backgroundColor: BOARD.tagFace,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 4,
    overflow: "hidden",
    flexShrink: 0,
  },
  tagAnswered: {
    marginTop: 0,
    marginBottom: 4,
    color: BOARD.greenText,
    borderColor: BOARD.answeredBorder,
    backgroundColor: "#0d1a14",
  },
  title: {
    flex: 1,
    minWidth: 0,
    color: BOARD.cardTitle,
    fontSize: 30,
    lineHeight: 35,
    fontWeight: "600",
  },
  titleCompact: {
    fontSize: 21,
    lineHeight: 26,
  },
  body: {
    marginTop: 8,
    color: BOARD.cardBody,
    fontSize: 19,
    lineHeight: 27,
  },
  bodyCompact: {
    fontSize: 15.5,
    lineHeight: 22,
  },
  closedNote: {
    marginTop: 10,
    color: BOARD.amber,
    fontSize: 15.5,
    lineHeight: 21,
    fontWeight: "600",
  },
  pick: {
    marginTop: 12,
  },
  pickLow: {
    marginTop: 8,
  },
  pickNote: {
    backgroundColor: BOARD.pickFace,
    borderLeftWidth: 3,
    borderLeftColor: theme.colors.signature,
    borderRadius: 8,
    paddingTop: 9,
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  pickLabel: {
    marginBottom: 3,
    color: BOARD.pickLabel,
    fontSize: 10.5,
    fontWeight: "800",
    letterSpacing: 1.5,
    textTransform: "uppercase",
  },
  pickText: {
    color: BOARD.pickText,
    fontSize: 19,
    lineHeight: 27,
  },
  // Where the card is narrow (the chat open beside it) the field and Set take their own line.
  answerRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-start",
    gap: 10,
    marginTop: 12,
  },
  answerRowCompact: {
    marginTop: 10,
  },
  takeNarrow: {
    flexBasis: "100%",
  },
  keyLow: {
    minHeight: 48,
  },
  field: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 220,
    minWidth: 220,
    height: 56,
    borderWidth: 1,
    borderColor: BOARD.fieldBorder,
    borderRadius: 10,
    backgroundColor: BOARD.field,
    boxShadow: "inset 0 2px 4px rgba(0,0,0,0.6)",
  },
  // Set stays beside it; the longer keys of a question that closed go under it.
  fieldCompact: {
    flexBasis: 140,
    minWidth: 140,
    height: 48,
  },
  fieldText: {
    color: BOARD.text,
    fontSize: 17,
  },
  foldedText: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "baseline",
    gap: 10,
    paddingBottom: 4,
  },
  foldedTextCompact: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: 2,
  },
  foldedTitle: {
    flexShrink: 1,
    maxWidth: "45%",
    color: BOARD.answeredTitle,
    fontSize: 17,
    fontWeight: "600",
  },
  foldedTitleCompact: {
    maxWidth: "100%",
    fontSize: 15,
  },
  foldedAnswerCompact: {
    flexGrow: 0,
    flexBasis: "auto",
  },
  foldedAnswer: {
    flex: 1,
    minWidth: 0,
    color: BOARD.greenText,
    fontSize: 16,
  },
}));
