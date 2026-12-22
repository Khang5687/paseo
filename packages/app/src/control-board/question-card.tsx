import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { ScopedTheme, StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { FormTextInput } from "@/components/ui/form-field";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isQuestionAnswered } from "@/questions/answer-message";
import { saveQuestionAnswer } from "@/questions/answer-store";
import { afterTyping, useAnswerField } from "./answer-typing";
import { BOARD } from "./board-colors";
import { Key } from "./keycap";
import { Lamp } from "./parts";

const NO_FILES: AgentQuestionAnswer["files"] = [];

/**
 * One open ❓ question on the board: the agent's pick on a lit key, or the owner's own words.
 * It writes the same half answer Needs you and the chat's cards write, so all three agree. An
 * answered card folds to one green line with Change. Files stay on Needs you and the chat.
 */
export function BoardQuestionCard({
  serverId,
  agentId,
  question,
  answer,
}: {
  serverId: string;
  agentId: string;
  question: AgentOpenQuestion;
  answer: AgentQuestionAnswer | undefined;
}): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const answered = isQuestionAnswered(answer);
  // Typing keeps the card open until Set, Enter or the pick key, as on Needs you.
  const [editing, setEditing] = useState(!answered);
  const folded = answered && !editing;
  const field = useAnswerField(!folded);
  const files = answer?.files ?? NO_FILES;
  const save = useCallback(
    (next: Omit<AgentQuestionAnswer, "updatedAt">) =>
      saveQuestionAnswer({ serverId, agentId, questionId: question.id, answer: next }),
    [agentId, question.id, serverId],
  );
  // Uncontrolled field, rebuilt only when the answer changes on another device.
  const fieldText = answer && !answer.pick ? answer.text : "";
  const typedRef = useRef(fieldText);
  const [fieldKey, setFieldKey] = useState(0);
  useEffect(() => {
    if (typedRef.current === fieldText) return;
    typedRef.current = fieldText;
    setFieldKey((key) => key + 1);
  }, [fieldText]);
  const handleTakePick = useCallback(
    () =>
      afterTyping(() => {
        save({ pick: true, text: "", files });
        setEditing(false);
      }),
    [files, save],
  );
  const handleChangeText = useCallback(
    (text: string) => {
      typedRef.current = text;
      setEditing(true);
      save({ pick: false, text, files });
    },
    [files, save],
  );
  const handleSet = useCallback(() => {
    if (answered) afterTyping(() => setEditing(false));
  }, [answered]);
  const handleChange = useCallback(() => setEditing(true), []);
  const tag = question.label ?? "?";
  const testId = `board-question-${question.id}`;

  if (folded) {
    return (
      <FoldedCard
        question={question}
        answer={answer}
        tag={tag}
        testId={testId}
        onChange={handleChange}
      />
    );
  }

  return (
    <View
      ref={field.card}
      style={[styles.card, isCompact ? styles.cardCompact : null]}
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
      {question.pick ? (
        <View style={styles.pick}>
          <Text style={styles.pickLabel}>{t("board.agentPick")}</Text>
          <Text style={[styles.pickText, isCompact ? styles.bodyCompact : null]}>
            {question.pick}
          </Text>
        </View>
      ) : null}
      <View
        ref={field.row}
        style={[styles.answerRow, isCompact ? styles.answerRowCompact : null]}
        collapsable={false}
      >
        {question.pick ? (
          <Key
            label={t("board.takePick")}
            tone="lit"
            onPress={handleTakePick}
            style={isCompact ? styles.takeCompact : null}
            testID={`${testId}-pick`}
          />
        ) : null}
        {/* The field takes the dark theme so its text, caret and placeholder read on the board. */}
        <ScopedTheme name="dark">
          <FormTextInput
            ref={field.box}
            resetKey={fieldKey}
            initialValue={fieldText}
            onChangeText={handleChangeText}
            onSubmitEditing={handleSet}
            onFocus={field.onFocus}
            onBlur={field.onBlur}
            placeholder={t("board.ownWords")}
            returnKeyType="done"
            size="md"
            frameStyle={[styles.field, isCompact ? styles.fieldCompact : null]}
            inputStyle={styles.fieldText}
            accessibilityLabel={t("board.ownWordsFor", { label: tag })}
            testID={`${testId}-text`}
          />
        </ScopedTheme>
        <Key label={t("board.set")} onPress={handleSet} testID={`${testId}-set`} />
      </View>
    </View>
  );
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
  const answerText = answer?.pick ? (question.pick ?? t("questions.yes")) : (answer?.text ?? "");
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
        <Text style={styles.foldedAnswer} numberOfLines={1}>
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
  pick: {
    marginTop: 12,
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
  takeCompact: {
    flexBasis: "100%",
  },
  field: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 220,
    minWidth: 0,
    height: 56,
    borderWidth: 1,
    borderColor: BOARD.fieldBorder,
    borderRadius: 10,
    backgroundColor: BOARD.field,
    boxShadow: "inset 0 2px 4px rgba(0,0,0,0.6)",
  },
  fieldCompact: {
    flexBasis: 0,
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
  foldedAnswer: {
    flex: 1,
    minWidth: 0,
    color: BOARD.greenText,
    fontSize: 16,
  },
}));
