import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import * as Clipboard from "expo-clipboard";
import { Text, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import { ScopedTheme, StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { stripMarkdownToText } from "@getpaseo/protocol/agent-attention-notification";
import { useMarkdownParserReady } from "@/components/markdown/parser-ready";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { FormTextInput } from "@/components/ui/form-field";
import { useIsCompactFormFactor } from "@/constants/layout";
import { questionKey } from "@/needs-you/model";
import {
  answerInWords,
  answerParts,
  isQuestionAnswered,
  togglePick,
  type AnswerDraft,
} from "@/questions/answer-message";
import {
  answerKey,
  readAnswerOnCard,
  saveQuestionAnswer,
  takePickBack,
} from "@/questions/answer-store";
import { useAnswersInMessageBox } from "@/questions/in-message-box";
import { showMessageBox } from "@/questions/message-box";
import { afterTyping, useAnswerField } from "./answer-typing";
import { DarkScope } from "./dark-scope";
import { BOARD } from "./board-colors";
import { Key } from "./keycap";
import { Lamp } from "./parts";
import {
  clearTypedIn,
  dropClosedQuestion,
  setClosedQuestionWords,
  setTypedIn,
  useBoardPlace,
} from "./place-store";
import { boardText } from "./text-size";

/**
 * The words in an answer box. While the cursor is in it nothing from another device replaces them;
 * once he leaves it, the words he typed there win over what came in, and a box he only looked at
 * shows it. `onFinishedElsewhere` runs when an answer was finished outside the card (All picks,
 * another screen) while the cursor was not in its box.
 */
function useAnswerWords({
  boxKey,
  shownText,
  finished,
  closed,
  onKeepWords,
  onFinishedElsewhere,
}: {
  /** `questionKey`. */
  boxKey: string;
  /** What the saved answer puts in the box. */
  shownText: string;
  /** The saved answer is a pick or words he set, not a draft. */
  finished: boolean;
  /** The question closed while he typed in it: his words belong to the closed card. */
  closed: boolean;
  onKeepWords: (text: string) => void;
  onFinishedElsewhere: () => void;
}) {
  // Uncontrolled field, rebuilt only when the answer changes on another device.
  const [fieldKey, setFieldKey] = useState(0);
  const words = useRef(shownText);
  const cursor = useRef<"away" | "in" | "typed">("away");
  const wasFinished = useRef(finished);
  useEffect(() => {
    const justFinished = finished && !wasFinished.current;
    wasFinished.current = finished;
    if (cursor.current !== "away") return;
    const changed = words.current !== shownText;
    if (changed) {
      words.current = shownText;
      setFieldKey((key) => key + 1);
    }
    if (justFinished || (changed && finished)) onFinishedElsewhere();
  }, [finished, onFinishedElsewhere, shownText]);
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
      wasFinished.current = true;
      onKeepWords(words.current);
      return;
    }
    words.current = shownText;
    setFieldKey((key) => key + 1);
  }, [boxKey, closed, onKeepWords, shownText]);
  return { fieldKey, enter, type, leave };
}

interface QuestionAnswerInput {
  serverId: string;
  agentId: string;
  question: AgentOpenQuestion;
  answer: AgentQuestionAnswer | undefined;
}

/**
 * Answering one open ❓ question: the pick, the owner's own words, or both. It writes the same half answer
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
  // Typing keeps the card open until Set, Enter or the pick key, as on Needs you; an answer finished
  // outside the card folds it as they do. Change opens it again.
  const [editing, setEditing] = useState(!answered);
  const fold = useCallback(() => setEditing(false), []);
  const folded = folds && answered && !editing;
  const field = useAnswerField(!folded);
  const closed = useBoardPlace((state) =>
    state.closedQuestions.find((entry) => entry.key === boxKey),
  );
  const save = useCallback(
    (next: AnswerDraft) =>
      saveQuestionAnswer({ serverId, agentId, questionId: question.id, answer: next }),
    [agentId, question.id, serverId],
  );
  const saveWords = useCallback(
    (text: string) => save(answerInWords(answer, text)),
    [answer, save],
  );
  // The words the box shows when he is not typing: his own, never the agent's pick.
  const fieldText = closed ? closed.words : (answer?.text ?? "");
  const { fieldKey, enter, type, leave } = useAnswerWords({
    boxKey,
    shownText: fieldText,
    finished: answered,
    closed: closed !== undefined,
    onKeepWords: saveWords,
    onFinishedElsewhere: fold,
  });
  const { box, onFocus: enterField, onBlur: leaveField } = field;
  const handleFocus = useCallback(() => {
    enter();
    enterField();
    onEnter?.();
  }, [enter, enterField, onEnter]);
  // The words first: leaving the field runs the key he pressed, which reads them.
  const handleBlur = useCallback(() => {
    leave();
    leaveField();
  }, [leave, leaveField]);
  const finish = useCallback(() => {
    setEditing(false);
    onAnswered?.();
  }, [onAnswered]);
  const hasPick = answer?.pick ?? false;
  // A pick he took already is taken back, and the card stays.
  const takePick = useCallback(
    () =>
      afterTyping(() => {
        const next = togglePick(readAnswerOnCard({ serverId, agentId, question }));
        save(next);
        if (next.pick) finish();
      }),
    [agentId, finish, question, save, serverId],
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
    [boxKey, closed, saveWords, type],
  );
  const set = useCallback(() => {
    if (answered) {
      afterTyping(finish);
      return;
    }
    // Words left half-typed on another screen are a draft: Set finishes the ones he sees here.
    const { typedIn } = useBoardPlace.getState();
    const words = typedIn?.key === boxKey ? typedIn.words : fieldText;
    if (closed) return;
    if (!words.trim()) {
      // Nothing to set yet: the cursor shows him where his words go.
      box.current?.focus();
      return;
    }
    afterTyping(() => {
      saveWords(words);
      finish();
    });
  }, [answered, box, boxKey, closed, fieldText, finish, saveWords]);
  const change = useCallback(() => {
    takePickBack({ serverId, agentId, question });
    setEditing(true);
  }, [agentId, question, serverId]);
  const isInMessageBox = useAnswersInMessageBox().has(answerKey(serverId, agentId, question.id));
  const openMessageBox = useCallback(() => showMessageBox(serverId, agentId), [agentId, serverId]);
  const [writesNow, setWritesNow] = useState(false);
  const addWords = useCallback(() => {
    setEditing(true);
    setWritesNow(true);
  }, []);
  // Its box is there from this render on.
  useEffect(() => {
    if (!writesNow) return;
    setWritesNow(false);
    box.current?.focus();
  }, [box, writesNow]);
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
    hasPick,
    isInMessageBox,
    openMessageBox,
    takePick,
    set,
    change,
    addWords,
  };
}

export type QuestionAnswering = ReturnType<typeof useQuestionAnswer>;

/** Lines of his own words the box shows before it scrolls. */
const MAX_LINES = 4;
const FIELD_LINE = 23;

/** The box for his own words. It grows with them, so he can read all of an answer back. */
export function OwnWordsField({
  answering,
  style,
}: {
  answering: QuestionAnswering;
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
        placeholder={t(answering.hasPick ? "questions.addToPick" : "board.ownWords")}
        multiline
        // react-native-web reads only the first, native the second.
        blurOnSubmit
        submitBehavior="blurAndSubmit"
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

/** The agent's pick: lit while he can take it, green once he took it; then a tap takes it back. */
export function TakePickKey({
  answering,
  style,
}: {
  answering: QuestionAnswering;
  style?: StyleProp<ViewStyle>;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <Key
      label={t(answering.hasPick ? "board.pickTaken" : "board.takePick")}
      tone={answering.hasPick ? "ok" : "lit"}
      onPress={answering.takePick}
      style={style}
      testID={`${answering.testId}-pick`}
    />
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
 * One open question on the phone's board: the agent's pick on a lit key, the owner's own words, or
 * both. An answered card folds to a green line with Change. Files stay on Needs you and the chat.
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
        onAddWords={answering.addWords}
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
        <Text style={[styles.title, isCompact ? styles.titleCompact : null]}>
          {stripMarkdownToText(question.title)}
        </Text>
      </View>
      <QuestionBody text={question.body} style={styles.body} />
      <ClosedNote answering={answering} />
      {question.pick ? (
        <PickNote pick={question.pick} style={low ? styles.pickLow : styles.pick} />
      ) : null}
      <View
        ref={field.row}
        style={[styles.answerRow, isCompact ? styles.answerRowCompact : null]}
        collapsable={false}
      >
        {answering.isInMessageBox ? (
          <InMessageBox answering={answering} />
        ) : (
          <>
            {question.pick && !onlyWords ? (
              <TakePickKey
                answering={answering}
                style={[keyStyle, isNarrow ? styles.takeNarrow : null]}
              />
            ) : null}
            <OwnWordsField answering={answering} style={isCompact ? styles.fieldCompact : null} />
            <SetKeys answering={answering} style={keyStyle} />
          </>
        )}
      </View>
    </View>
  );
}

/**
 * An agent's Markdown in the dark theme. It waits for the parser: a block that mounts after the
 * scope's own render takes the app's theme, and on a cold start every block would.
 */
function DarkMarkdown({ text }: { text: string }): ReactElement | null {
  const isParserReady = useMarkdownParserReady();
  if (!isParserReady) return null;
  return (
    <DarkScope>
      <MarkdownRenderer text={text} />
    </DarkScope>
  );
}

/** The words under a question's title, as the chat shows them. */
export function QuestionBody({
  text,
  style,
}: {
  text: string;
  style?: StyleProp<ViewStyle>;
}): ReactElement | null {
  if (!text.trim()) return null;
  return (
    <View style={style}>
      <DarkMarkdown text={text} />
    </View>
  );
}

/** What the agent would pick. */
export function PickNote({
  pick,
  style,
}: {
  pick: string;
  style?: StyleProp<ViewStyle>;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={[styles.pickNote, style]}>
      <Text style={styles.pickLabel}>{t("questions.myPick")}</Text>
      <DarkMarkdown text={pick} />
    </View>
  );
}

/** In place of the answer keys while his answer stands in the chat's message box. */
export function InMessageBox({ answering }: { answering: QuestionAnswering }): ReactElement {
  const { t } = useTranslation();
  return (
    <>
      <Text style={styles.inMessageBox} testID={`${answering.testId}-in-box`}>
        {t("questions.inMessageBox")}
      </Text>
      <Key
        label={t("board.openChat")}
        arrow
        onPress={answering.openMessageBox}
        testID={`${answering.testId}-show-box`}
      />
    </>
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

/**
 * What he answered; a pick he took stays the agent's words. What he added to it has its own lines,
 * so a long pick never hides it.
 */
export function AnswerWords({
  question,
  answer,
  lines,
  style,
}: {
  question: AgentOpenQuestion;
  answer: AgentQuestionAnswer | undefined;
  /** Lines each of the two shows. */
  lines: number;
  style: StyleProp<TextStyle>;
}): ReactElement {
  const { t } = useTranslation();
  const shown = answerParts(question, answer, t);
  return (
    <>
      <Text style={style} numberOfLines={lines}>
        {shown.answer}
      </Text>
      {shown.added ? (
        <Text style={style} numberOfLines={lines}>
          {shown.added}
        </Text>
      ) : null}
    </>
  );
}

/** An answered card folded to a green line, with Change to open it again. */
function FoldedCard({
  question,
  answer,
  tag,
  testId,
  onAddWords,
  onChange,
}: {
  question: AgentOpenQuestion;
  answer: AgentQuestionAnswer | undefined;
  tag: string;
  testId: string;
  onAddWords: () => void;
  onChange: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  return (
    <View style={[styles.card, styles.folded]} testID={`${testId}-answered`}>
      <Lamp on tone="green" />
      <Text style={[styles.tag, styles.tagAnswered]}>{tag}</Text>
      <View style={[styles.foldedText, isCompact ? styles.foldedTextCompact : null]}>
        <Text
          style={[styles.foldedTitle, isCompact ? styles.foldedTitleCompact : null]}
          numberOfLines={1}
        >
          {stripMarkdownToText(question.title)}
        </Text>
        <AnswerWords
          question={question}
          answer={answer}
          // One line on a phone holds only "Agent's pick:", not the pick.
          lines={isCompact ? 3 : 2}
          style={[styles.foldedAnswer, isCompact ? styles.foldedAnswerCompact : null]}
        />
      </View>
      <View style={styles.foldedKeys}>
        {answer?.pick ? (
          <Key
            label={t("questions.addWords")}
            small
            onPress={onAddWords}
            testID={`${testId}-add-words`}
          />
        ) : null}
        <Key label={t("questions.change")} small onPress={onChange} testID={`${testId}-change`} />
      </View>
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
  // The keys take their own line where they would leave the answer too little room.
  folded: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 12,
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
    fontSize: boardText(theme, 12.5),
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
    fontSize: boardText(theme, 30),
    lineHeight: boardText(theme, 35),
    fontWeight: "600",
  },
  titleCompact: {
    fontSize: boardText(theme, 21),
    lineHeight: boardText(theme, 26),
  },
  body: {
    marginTop: 8,
  },
  inMessageBox: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 160,
    minWidth: 160,
    alignSelf: "center",
    color: BOARD.greenText,
    fontSize: boardText(theme, 16),
  },
  closedNote: {
    marginTop: 10,
    color: BOARD.amber,
    fontSize: boardText(theme, 15.5),
    lineHeight: boardText(theme, 21),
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
    fontSize: boardText(theme, 10.5),
    fontWeight: "800",
    letterSpacing: 1.5,
    textTransform: "uppercase",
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
    minHeight: 56,
    justifyContent: "center",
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
    minHeight: 48,
  },
  fieldText: {
    color: BOARD.text,
    fontSize: boardText(theme, 17),
    lineHeight: boardText(theme, FIELD_LINE),
    maxHeight: boardText(theme, FIELD_LINE) * MAX_LINES,
    _web: { fieldSizing: "content" },
  },
  foldedKeys: {
    flexDirection: "row",
    gap: 8,
    marginLeft: "auto",
  },
  foldedText: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 130,
    minWidth: 130,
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
    fontSize: boardText(theme, 17),
    fontWeight: "600",
  },
  foldedTitleCompact: {
    maxWidth: "100%",
    fontSize: boardText(theme, 15),
  },
  foldedAnswerCompact: {
    flexGrow: 0,
    flexBasis: "auto",
  },
  foldedAnswer: {
    flex: 1,
    minWidth: 0,
    color: BOARD.greenText,
    fontSize: boardText(theme, 16),
  },
}));
