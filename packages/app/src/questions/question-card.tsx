import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Check from "lucide-react-native/icons/check";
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
  answerParts,
  isQuestionAnswered,
  togglePick,
  type AnswerDraft,
} from "./answer-message";
import { ANSWERED_CARD_DATASET, OPEN_CARD_DATASET } from "./card-marks";
import { moveOnFromAnswer } from "./move-on";
import { useAnswersInMessageBox } from "./in-message-box";
import { showMessageBox } from "./message-box";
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
// Two buttons beside less than this cut the pick off on a phone, so they go under it.
const FOLDED_ANSWER_MIN_WIDTH = 220;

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

/**
 * One open ❓ question as a card: "Go with pick", your own words or both, and files. An answered
 * card folds to a green line with Change, and Add words when it is a pick. Answers save as you go
 * and reach every device; words nobody finished (no Enter, no Send) show there as a draft, with
 * "Use it".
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
  const [addsWords, setAddsWords] = useState(false);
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
  const fieldText = answer?.text ?? "";
  const typedRef = useRef(fieldText);
  const [fieldKey, setFieldKey] = useState(0);
  useEffect(() => {
    if (typedRef.current === fieldText) return;
    typedRef.current = fieldText;
    setFieldKey((key) => key + 1);
  }, [fieldText]);
  const cardRef = useRef<View>(null);
  // Without the pick, the words he added count as words he is typing here.
  const savePick = useCallback(
    (next: AnswerDraft) => {
      typedHereRef.current ||= next.draft === true;
      save(next, next.draft);
    },
    [save],
  );
  // A lit pick tapped again is taken back and the card stays open.
  const handleGoWithPick = useCallback(() => {
    const next = togglePick(answer);
    savePick(next);
    if (next.pick) moveOnFromAnswer(cardRef.current);
    setEditing(!next.pick);
  }, [answer, savePick]);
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
    const text = answer?.text ?? "";
    if (!text.trim() && !answer?.pick) return;
    save(answerInWords(answer, text));
    moveOnFromAnswer(cardRef.current);
    setEditing(false);
  }, [answer, save]);
  // Change takes a pick back; typed words stay to be edited.
  const handleChange = useCallback(() => {
    const next = answerAfterChange(answer);
    if (next) savePick(next);
    setAddsWords(false);
    setEditing(true);
  }, [answer, savePick]);
  const handleAddWords = useCallback(() => {
    setAddsWords(true);
    setEditing(true);
  }, []);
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
  const isInMessageBox = useAnswersInMessageBox().has(cardKey);

  if (isInMessageBox) {
    return <MovedCard serverId={serverId} agentId={agentId} question={question} />;
  }

  if (answered && !editing && !isSpeaking) {
    return (
      <FoldedCard
        question={question}
        answer={answer}
        onAddWords={handleAddWords}
        onChange={handleChange}
      />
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
        opensToType={addsWords}
        cardKey={cardKey}
        text={fieldText}
        resetKey={String(fieldKey)}
        onChangeText={handleChangeText}
        onSubmit={handleFinishText}
        placeholder={t(answer?.pick ? "questions.addToPick" : "questions.ownPlaceholder")}
        about={heading}
        testID={`open-question-${question.id}-text`}
      />
      <DraftNote question={question} answer={answer} onUse={handleFinishText} />
      <AnswerFileList files={files} onRemove={handleRemoveFile} />
    </View>
  );
}

/** Under words nobody finished: Send skips them until he uses them. */
function DraftNote({
  question,
  answer,
  onUse,
}: {
  question: AgentOpenQuestion;
  answer: AgentQuestionAnswer | undefined;
  onUse: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  if (!answer?.draft || !answer.text.trim()) return null;
  return (
    <View style={styles.actions}>
      <Text style={styles.note} testID={`open-question-${question.id}-draft`}>
        {t("questions.draft")}
      </Text>
      <Button
        variant="ghost"
        size="sm"
        onPress={onUse}
        accessibilityLabel={`${t("questions.useDraft")}: ${questionHeading(question)}`}
        testID={`open-question-${question.id}-use-draft`}
      >
        {t("questions.useDraft")}
      </Button>
    </View>
  );
}

/** An answered card: what goes out for it, with Add words on a pick. */
function FoldedCard({
  question,
  answer,
  onAddWords,
  onChange,
}: {
  question: AgentOpenQuestion;
  answer: AgentQuestionAnswer | undefined;
  onAddWords: () => void;
  onChange: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const heading = questionHeading(question);
  const shown = answerParts(question, answer, t);
  return (
    <View style={styles.folded} testID={`open-question-${question.id}-answered`}>
      <View style={styles.foldedAnswer}>
        <ThemedCheck size={14} uniProps={successIconMapping} />
        <View style={styles.foldedLines}>
          <Text style={styles.foldedText} numberOfLines={3}>
            {`${heading} · ${shown.answer}`}
          </Text>
          {shown.added ? (
            <Text style={styles.foldedText} numberOfLines={3}>
              {shown.added}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.foldedButtons}>
        {answer?.pick ? (
          <Button
            variant="ghost"
            size="sm"
            onPress={onAddWords}
            accessibilityLabel={`${t("questions.addWords")}: ${heading}`}
            testID={`open-question-${question.id}-add-words`}
          >
            {t("questions.addWords")}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          onPress={onChange}
          accessibilityLabel={`${t("questions.change")}: ${heading}`}
          testID={`open-question-${question.id}-change`}
        >
          {t("questions.change")}
        </Button>
      </View>
    </View>
  );
}

/** The card while its answer stands in the chat's message box. */
function MovedCard({
  serverId,
  agentId,
  question,
}: {
  serverId: string;
  agentId: string;
  question: AgentOpenQuestion;
}): ReactElement {
  const { t } = useTranslation();
  const heading = questionHeading(question);
  const handleShow = useCallback(() => showMessageBox(serverId, agentId), [agentId, serverId]);
  return (
    <View style={[styles.folded, styles.moved]} testID={`open-question-${question.id}-in-box`}>
      <Text style={[styles.note, styles.movedText]} numberOfLines={3}>
        {`${heading} · ${t("questions.inMessageBox")}`}
      </Text>
      <Button
        variant="ghost"
        size="sm"
        onPress={handleShow}
        accessibilityLabel={`${t("questions.showMessageBox")}: ${heading}`}
        testID={`open-question-${question.id}-show-box`}
      >
        {t("questions.showMessageBox")}
      </Button>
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
  // The buttons take their own line where they would leave the answer too little room.
  folded: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.spacing[2],
    paddingLeft: theme.spacing[3],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.statusSuccessTint,
  },
  moved: {
    backgroundColor: theme.colors.surface1,
  },
  movedText: {
    flexGrow: 1,
    flexBasis: FOLDED_ANSWER_MIN_WIDTH,
  },
  foldedAnswer: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: FOLDED_ANSWER_MIN_WIDTH,
    // Without it iOS and Android keep the buttons beside the answer, however little room it has.
    minWidth: FOLDED_ANSWER_MIN_WIDTH,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  foldedLines: {
    flex: 1,
    minWidth: 0,
    paddingRight: theme.spacing[2],
  },
  foldedButtons: {
    flexDirection: "row",
    marginLeft: "auto",
  },
  foldedText: {
    color: theme.colors.statusSuccess,
    fontSize: theme.fontSize.base,
  },
}));
