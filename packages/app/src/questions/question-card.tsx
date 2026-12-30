import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Check from "lucide-react-native/icons/check";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { stripMarkdownToText } from "@getpaseo/protocol/agent-attention-notification";
import type {
  AgentOpenQuestion,
  AgentQuestionAnswer,
  AgentQuestionAnswerFile,
} from "@getpaseo/protocol/messages";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { Button } from "@/components/ui/button";
import { dictationStore, selectDictation } from "@/dictation";
import { useQuestionsOnTheWay } from "./on-the-way";
import { useAnswerFor } from "@/needs-you/send-every-chat";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { AnswerBox } from "./answer-box";
import { AnswerFileList, AttachFilesButton } from "./answer-files";
import {
  answerAfterChange,
  answerInWords,
  isQuestionAnswered,
  togglePick,
  type AnswerDraft,
} from "./answer-message";
import { ANSWERED_CARD_DATASET, OPEN_CARD_DATASET } from "./card-marks";
import { moveOnFromAnswer } from "./move-on";
import {
  answerKey,
  changeAnswerFiles,
  saveQuestionAnswer,
  stopTypingAnswer,
  useQuestionAnswerStore,
} from "./answer-store";
import { spokenAnswerKey } from "./spoken-answer";

const ThemedCheck = withUnistyles(Check);
const successIconMapping = (theme: Theme) => ({ color: theme.colors.statusSuccess });

const EMPTY_QUESTIONS: readonly AgentOpenQuestion[] = [];
const EMPTY_FILES: AgentQuestionAnswerFile[] = [];

/** An agent's open ❓ questions, with the answer each card shows: this device's or the host's. */
export function useOpenQuestionAnswers(serverId: string, agentId: string) {
  const open = useSessionStore((state) => {
    const session = state.sessions[serverId];
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    return agent?.openQuestions ?? EMPTY_QUESTIONS;
  });
  const onTheWay = useQuestionsOnTheWay();
  const questions = useMemo(
    () => open.filter((question) => !onTheWay.has(answerKey(serverId, agentId, question.id))),
    [agentId, onTheWay, open, serverId],
  );
  const answerFor = useAnswerFor();
  const answers = useMemo(() => {
    const result = new Map<string, AgentQuestionAnswer>();
    for (const question of questions) {
      const answer = answerFor(serverId, agentId, question);
      if (answer) result.set(question.id, answer);
    }
    return result;
  }, [agentId, answerFor, questions, serverId]);
  return { questions, answers };
}

/** "Q5 · Theme", as plain words. */
export function questionHeading(question: Pick<AgentOpenQuestion, "label" | "title">): string {
  const title = stripMarkdownToText(question.title).trim();
  return question.label ? `${question.label} · ${title}` : title;
}

function foldedAnswerText(
  question: AgentOpenQuestion,
  answer: AgentQuestionAnswer | undefined,
  t: TFunction,
): string {
  if (!answer?.pick) return answer?.text ?? "";
  if (!question.pick) return t("questions.yes");
  return t("questions.agentPick", { pick: stripMarkdownToText(question.pick).trim() });
}

/**
 * One open ❓ question as a card: "Go with pick", your own words, and files. An answered card
 * folds to a green line with Change. Answers save as you go and reach every device; words nobody
 * finished (no Enter, no Send) show there as a draft, with "Use it".
 */
export function QuestionCard({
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
  const client = useHostRuntimeClient(serverId);
  const answered = isQuestionAnswered(answer);
  // A card opens folded when it is answered. One that is open stays open when the answer comes
  // from another device (its pick lights up); Enter, "Go with pick" or All picks here folds it.
  const [editing, setEditing] = useState(!answered);
  // He sees his recording on the card, whatever the answer became meanwhile.
  const spokenKey = spokenAnswerKey({ serverId, agentId, questionId: question.id });
  const isSpeaking = useStore(
    dictationStore,
    (state) => selectDictation(state, spokenKey).status.kind !== "idle",
  );
  const files = answer?.files ?? EMPTY_FILES;
  const cardKey = answerKey(serverId, agentId, question.id);
  const fold = useQuestionAnswerStore((state) => state.folds[cardKey]);
  const [seenFold, setSeenFold] = useState(fold);
  if (fold !== seenFold) {
    setSeenFold(fold);
    setEditing(false);
  }
  const save = useCallback(
    (next: AnswerDraft, typing = false) =>
      saveQuestionAnswer({
        serverId,
        agentId,
        questionId: question.id,
        question,
        answer: next,
        typing,
      }),
    [agentId, question, serverId],
  );
  const typedHereRef = useRef(false);
  useEffect(
    () => () => {
      if (typedHereRef.current) stopTypingAnswer(cardKey);
    },
    [cardKey],
  );
  // The field is uncontrolled; it is rebuilt only when the answer changes on another device,
  // never for this device's own typing, which would drop the caret.
  const fieldText = answer && !answer.pick ? answer.text : "";
  const typedRef = useRef(fieldText);
  const [fieldKey, setFieldKey] = useState(0);
  useEffect(() => {
    if (typedRef.current === fieldText) return;
    typedRef.current = fieldText;
    setFieldKey((key) => key + 1);
  }, [fieldText]);
  const cardRef = useRef<View>(null);
  // A lit pick tapped again is taken back and the card stays open.
  const handleGoWithPick = useCallback(() => {
    const next = togglePick(answer);
    save(next);
    if (next.pick) moveOnFromAnswer(cardRef.current);
    setEditing(!next.pick);
  }, [answer, save]);
  const handleChangeText = useCallback(
    (text: string) => {
      typedRef.current = text;
      typedHereRef.current = true;
      setEditing(true);
      save(answerInWords(answer, text), true);
    },
    [answer, save],
  );
  // They count now, as words he types here do. In a sheet the field can come back a render before
  // `answer` has them, so `typedRef` keeps its value and the effect above fills the field in.
  const handleSpoken = useCallback(() => {
    typedHereRef.current = true;
    setEditing(true);
  }, []);
  // Enter, or "Use it" on a draft: the words are the answer now, on every device.
  const handleFinishText = useCallback(() => {
    const text = answer?.pick ? "" : (answer?.text ?? "");
    if (!text.trim()) return;
    save(answerInWords(answer, text));
    moveOnFromAnswer(cardRef.current);
    setEditing(false);
  }, [answer, save]);
  // Change takes a pick back (the card opens fresh); typed words stay to be edited.
  const handleChange = useCallback(() => {
    const next = answerAfterChange(answer);
    if (next) save(next);
    setEditing(true);
  }, [answer, save]);
  const changeFiles = useCallback(
    (change: (current: readonly AgentQuestionAnswerFile[]) => AgentQuestionAnswerFile[]) =>
      changeAnswerFiles({ serverId, agentId, questionId: question.id, change }),
    [agentId, question.id, serverId],
  );
  const handleAddFiles = useCallback(
    (added: AgentQuestionAnswerFile[]) => changeFiles((current) => [...current, ...added]),
    [changeFiles],
  );
  const handleRemoveFile = useCallback(
    (fileId: string) => changeFiles((current) => current.filter((file) => file.id !== fileId)),
    [changeFiles],
  );
  const heading = questionHeading(question);

  if (answered && !editing && !isSpeaking) {
    return (
      <View style={styles.folded} testID={`open-question-${question.id}-answered`}>
        <ThemedCheck size={14} uniProps={successIconMapping} />
        <Text style={styles.foldedText} numberOfLines={3}>
          {`${heading} · ${foldedAnswerText(question, answer, t)}`}
        </Text>
        <Button
          variant="ghost"
          size="sm"
          onPress={handleChange}
          accessibilityLabel={`${t("questions.change")}: ${heading}`}
          testID={`open-question-${question.id}-change`}
        >
          {t("questions.change")}
        </Button>
      </View>
    );
  }

  return (
    <View
      ref={cardRef}
      style={styles.card}
      dataSet={answered ? ANSWERED_CARD_DATASET : OPEN_CARD_DATASET}
      testID={`open-question-${question.id}`}
    >
      <Text style={styles.title}>{heading}</Text>
      {question.body ? <MarkdownRenderer text={question.body} compact muted /> : null}
      {question.pick ? (
        <MarkdownRenderer text={`➡️ **${t("questions.myPick")}** ${question.pick}`} compact />
      ) : null}
      {question.reply ? (
        <Text style={styles.note} testID={`open-question-${question.id}-sent`}>
          {t("questions.sentWaiting", { text: question.reply.text })}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {question.pick ? (
          <Button
            variant={answer?.pick ? "default" : "secondary"}
            size="sm"
            onPress={handleGoWithPick}
            accessibilityLabel={`${t("questions.goWithPick")}: ${heading}`}
            testID={`open-question-${question.id}-pick`}
          >
            {t("questions.goWithPick")}
          </Button>
        ) : null}
        <AttachFilesButton
          client={client}
          files={files}
          onAdd={handleAddFiles}
          about={heading}
          testID={`open-question-${question.id}-attach`}
        />
      </View>
      <AnswerBox
        serverId={serverId}
        agentId={agentId}
        question={question}
        isSpeaking={isSpeaking}
        onSpoken={handleSpoken}
        cardKey={cardKey}
        text={fieldText}
        resetKey={String(fieldKey)}
        onChangeText={handleChangeText}
        onSubmit={handleFinishText}
        placeholder={t("questions.ownPlaceholder")}
        about={heading}
        testID={`open-question-${question.id}-text`}
      />
      {answer?.draft && fieldText.trim() ? (
        <View style={styles.actions}>
          <Text style={styles.note} testID={`open-question-${question.id}-draft`}>
            {t("questions.draft")}
          </Text>
          <Button
            variant="ghost"
            size="sm"
            onPress={handleFinishText}
            accessibilityLabel={`${t("questions.useDraft")}: ${heading}`}
            testID={`open-question-${question.id}-use-draft`}
          >
            {t("questions.useDraft")}
          </Button>
        </View>
      ) : null}
      <AnswerFileList files={files} onRemove={handleRemoveFile} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  note: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  folded: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingLeft: theme.spacing[3],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.statusSuccessTint,
  },
  foldedText: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.statusSuccess,
    fontSize: theme.fontSize.base,
  },
}));
