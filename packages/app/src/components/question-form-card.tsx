import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Button } from "@/components/ui/button";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { useState, useCallback, useMemo, useRef, type ReactElement, type RefObject } from "react";
import {
  View,
  Text,
  Pressable,
  ScrollView,
  useWindowDimensions,
  type GestureResponderEvent,
  type PressableStateCallbackType,
} from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";
import Check from "lucide-react-native/icons/check";
import X from "lucide-react-native/icons/x";
import { useTranslation } from "react-i18next";
import type { PendingPermission } from "@/types/shared";
import type {
  AgentPermissionDraft,
  AgentPermissionDraftFile,
  AgentPermissionResponse,
} from "@getpaseo/protocol/agent-types";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { isWeb } from "@/constants/platform";
import { FormTextInput } from "@/components/ui/form-field";
import { CONTROL_FOCUS_RING_EXTENT } from "@/components/ui/control-geometry";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { ScrollableCodeSurface } from "@/components/ui/scrollable-code-surface";
import { AnswerFileList, AttachFilesButton } from "@/questions/answer-files";
import { MAX_ANSWER_FILES } from "@/questions/answer-message";
import { createAssistantImageOccurrenceKey } from "@/assistant-image/acquisition-cache";
import {
  MarkdownOccurrenceContext,
  useMarkdownOccurrenceContext,
} from "@/components/markdown/occurrence-context";
import {
  NO_ANSWER_YET,
  draftFromQuestionForm,
  areQuestionsAnswered,
  buildQuestionFormAnswerLists,
  buildQuestionFormAnswers,
  isOneTapQuestion,
  isQuestionAnswered,
  parseQuestionFormQuestions,
  questionFormFromDraft,
  questionShowsTextInput,
  resolveDismissLabel,
  shouldSubmitEmptyOnDismiss,
  type QuestionFiles,
  type QuestionFormDraftState,
  type QuestionFormQuestion,
  type QuestionOption,
} from "./question-form-card-core";
import type { GivenAnswer } from "@/agent-stream/permission-answers";
import { useQuestionFormDraftSync } from "./question-form-draft";

interface QuestionFormCardProps {
  permission: PendingPermission;
  /** `given`: the same answer as the box shows it. */
  onRespond: (response: AgentPermissionResponse, given: GivenQuestionAnswers) => void;
  /** An answer was given: the box takes no other one. */
  isLocked: boolean;
  /** That answer is on its way, so its button spins. One that waits for the host does not. */
  isSending: boolean;
  /** That answer, or the last one, which could not go out. */
  given: GivenQuestionAnswers | null;
  /** Where the answer is when the host does not have it. */
  notice: ReactElement | null;
  /** Uploads the files a box's answers carry; without it the box takes no files. */
  client?: DaemonClient | null;
  /** Saves the box's picks for every device; absent where the host cannot keep them. */
  onDraftChange?: (draft: AgentPermissionDraft) => void;
  /** The screen around the card scrolls it, so the card is as high as its words. */
  isUncapped?: boolean;
}

type GivenQuestionAnswers = Extract<GivenAnswer, { kind: "questions" }>;

const NO_FILES: readonly AgentPermissionDraftFile[] = [];

const IS_WEB = isWeb;
// Native previews are uncapped: inside the option's Pressable, Android never hands a
// drag to the preview's nested scroll, so lines past a cap would be unreachable.
const OPTION_PREVIEW_MAX_HEIGHT = IS_WEB ? 240 : undefined;
// The card never grows past this share of the window, so the question stays reachable and
// Dismiss/Submit stay on screen above the composer. Its body scrolls when it is taller.
const CARD_MAX_HEIGHT_FRACTION = 0.45;

// Links are independent actions. Ignore repeat clicks so double-click text selection
// toggles an option only once.
function isNonAnsweringClick(event: GestureResponderEvent | KeyboardEvent): boolean {
  if (!IS_WEB) return false;
  // React Native Web passes a native event for keyboard activation and a wrapped event for clicks.
  const nativeEvent = "nativeEvent" in event ? event.nativeEvent : event;
  if (nativeEvent instanceof MouseEvent && nativeEvent.detail > 1) return true;
  const target = nativeEvent.target;
  return target instanceof Element && target.closest("a") !== null;
}

function getQuestionInputPlaceholder({
  question,
  answerPlaceholder,
  otherPlaceholder,
}: {
  question: QuestionFormQuestion;
  answerPlaceholder: string;
  otherPlaceholder: string;
}): string {
  return (
    question.placeholder ?? (question.options.length === 0 ? answerPlaceholder : otherPlaceholder)
  );
}

interface QuestionOptionRowProps {
  qIndex: number;
  optIndex: number;
  option: QuestionOption;
  isSelected: boolean;
  multiSelect: boolean;
  isLocked: boolean;
  onToggle: (qIndex: number, optIndex: number, multiSelect: boolean) => void;
}

function QuestionOptionRow({
  qIndex,
  optIndex,
  option,
  isSelected,
  multiSelect,
  isLocked,
  onToggle,
}: QuestionOptionRowProps) {
  const { theme } = useUnistyles();

  const handlePress = useCallback(
    (event: GestureResponderEvent | KeyboardEvent) => {
      if (isNonAnsweringClick(event)) return;
      onToggle(qIndex, optIndex, multiSelect);
    },
    [onToggle, qIndex, optIndex, multiSelect],
  );

  const pressableStyle = useCallback(
    ({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.optionItem,
      (Boolean(hovered) || isSelected) && {
        backgroundColor: theme.colors.surface2,
      },
      pressed && styles.optionItemPressed,
    ],
    [isSelected, theme.colors.surface2],
  );

  const accessibilityState = useMemo(() => ({ checked: isSelected }), [isSelected]);

  // Static left-side control: square for multi-select, circle for single-select.
  // Always rendered so toggling only swaps fill/border — the row never reflows.
  const controlStyle = useMemo(
    () => [
      styles.selectionControl,
      multiSelect ? styles.selectionControlCheckbox : styles.selectionControlRadio,
      {
        borderColor: isSelected ? theme.colors.accent : theme.colors.foregroundExtraMuted,
        backgroundColor: isSelected && multiSelect ? theme.colors.accent : "transparent",
      },
    ],
    [isSelected, multiSelect, theme.colors.accent, theme.colors.foregroundExtraMuted],
  );
  const radioDotStyle = useMemo(
    () => [styles.selectionRadioDot, { backgroundColor: theme.colors.accent }],
    [theme.colors.accent],
  );

  return (
    <Pressable
      style={pressableStyle}
      onPress={handlePress}
      disabled={isLocked}
      accessibilityRole={multiSelect ? "checkbox" : "radio"}
      accessibilityLabel={option.label}
      accessibilityState={accessibilityState}
      aria-checked={isSelected}
    >
      <View style={styles.optionItemContent}>
        <View style={controlStyle}>
          {isSelected && multiSelect ? (
            <Check size={12} color={theme.colors.accentForeground} />
          ) : null}
          {isSelected && !multiSelect ? <View style={radioDotStyle} /> : null}
        </View>
        <View style={styles.optionTextBlock}>
          <MarkdownRenderer text={option.label} compact muted={!isSelected} selectable={false} />
          {option.description ? (
            <View testID="question-form-option-description">
              <MarkdownRenderer text={option.description} compact muted />
            </View>
          ) : null}
          {option.preview ? (
            // Shown for every option at once so they can be compared before picking.
            // Long lines wrap, as in Claude Code, since most previews are prose.
            <ScrollableCodeSurface
              tone="surface0"
              maxHeight={OPTION_PREVIEW_MAX_HEIGHT}
              horizontal={false}
              selectable={false}
              textStyle={styles.optionPreviewText}
              testID="question-form-option-preview"
            >
              {option.preview}
            </ScrollableCodeSurface>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

interface QuestionNavButtonProps {
  index: number;
  total: number;
  header: string;
  isActive: boolean;
  isAnswered: boolean;
  onSelect: (index: number) => void;
}

function QuestionNavButton({
  index,
  total,
  header,
  isActive,
  isAnswered,
  onSelect,
}: QuestionNavButtonProps) {
  const { theme } = useUnistyles();
  const accessibilityState = useMemo(() => ({ selected: isActive }), [isActive]);
  const handlePress = useCallback(() => {
    onSelect(index);
  }, [index, onSelect]);
  const pressableStyle = useCallback(
    ({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => {
      return [
        styles.questionNavButton,
        {
          backgroundColor:
            isActive || Boolean(hovered) ? theme.colors.surface2 : theme.colors.surface1,
          borderColor: isActive ? theme.colors.borderFocus : theme.colors.borderAccent,
        },
        pressed && styles.optionItemPressed,
      ];
    },
    [
      isActive,
      theme.colors.borderAccent,
      theme.colors.borderFocus,
      theme.colors.surface1,
      theme.colors.surface2,
    ],
  );
  const textStyle = useMemo(
    () => [
      styles.questionNavText,
      { color: isActive ? theme.colors.foreground : theme.colors.foregroundMuted },
    ],
    [isActive, theme.colors.foreground, theme.colors.foregroundMuted],
  );

  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={`Question ${index + 1} of ${total}`}
      accessibilityState={accessibilityState}
      aria-selected={isActive}
      testID={`question-form-question-nav-${index + 1}`}
      style={pressableStyle}
      onPress={handlePress}
    >
      {isAnswered ? (
        <Check
          size={12}
          color={isActive ? theme.colors.foreground : theme.colors.foregroundMuted}
        />
      ) : null}
      <Text style={textStyle} numberOfLines={1}>
        {header}
      </Text>
    </Pressable>
  );
}

interface QuestionNavProps {
  questions: QuestionFormQuestion[];
  activeIndex: number;
  isAnswered: (qIndex: number) => boolean;
  onSelect: (index: number) => void;
}

// Titled tabs (one per question header) with a check on answered ones. Hidden for
// a lone question — a single "1 of 1" tab carries no information.
function QuestionNav({ questions, activeIndex, isAnswered, onSelect }: QuestionNavProps) {
  if (questions.length <= 1) {
    return null;
  }
  return (
    <View
      style={styles.questionNav}
      testID="question-form-question-nav"
      accessibilityRole="tablist"
    >
      {questions.map((question, qIndex) => (
        <QuestionNavButton
          key={question.question}
          index={qIndex}
          total={questions.length}
          header={question.header}
          isActive={qIndex === activeIndex}
          isAnswered={isAnswered(qIndex)}
          onSelect={onSelect}
        />
      ))}
    </View>
  );
}

interface QuestionOtherInputProps {
  qIndex: number;
  inputRef: RefObject<EditingTextInputHandle | null>;
  accessibilityLabel: string;
  value: string;
  placeholder: string;
  isLocked: boolean;
  onChange: (qIndex: number, text: string) => void;
  onSubmit: () => void;
}

function QuestionOtherInput({
  qIndex,
  inputRef,
  accessibilityLabel,
  value,
  placeholder,
  isLocked,
  onChange,
  onSubmit,
}: QuestionOtherInputProps) {
  const handleChange = useCallback(
    (text: string) => {
      onChange(qIndex, text);
    },
    [onChange, qIndex],
  );
  return (
    <FormTextInput
      ref={inputRef}
      accessibilityLabel={accessibilityLabel}
      placeholder={placeholder}
      initialValue={value}
      onChangeText={handleChange}
      onSubmitEditing={onSubmit}
      editable={!isLocked}
      blurOnSubmit={false}
    />
  );
}

interface OneTapOptionButtonProps {
  optIndex: number;
  label: string;
  size: "sm" | "md";
  isLocked: boolean;
  isPicked: boolean;
  isSending: boolean;
  onAnswer: (optIndex: number) => void;
}

const PICKED_STATE = { selected: true };

function OneTapOptionButton({
  optIndex,
  label,
  size,
  isLocked,
  isPicked,
  isSending,
  onAnswer,
}: OneTapOptionButtonProps) {
  const handlePress = useCallback(() => onAnswer(optIndex), [onAnswer, optIndex]);
  return (
    <Button
      variant={isLocked && isPicked ? "default" : "secondary"}
      size={size}
      onPress={handlePress}
      disabled={isLocked}
      loading={isSending && isPicked}
      accessibilityState={isLocked && isPicked ? PICKED_STATE : undefined}
      accessibilityLabel={label}
      testID={`question-form-answer-${optIndex + 1}`}
    >
      {label}
    </Button>
  );
}

function QuestionText({ text }: { text: string }) {
  return (
    <View style={styles.questionHeader}>
      <View testID="question-form-current-question" style={styles.questionText}>
        <MarkdownRenderer text={text} compact />
      </View>
    </View>
  );
}

/** The card's frame, capped to a share of the window so its buttons never leave the screen. */
function useCardContainerStyle(isUncapped = false) {
  const { height: windowHeight } = useWindowDimensions();
  return useMemo(
    () => [
      styles.container,
      isUncapped ? null : { maxHeight: windowHeight * CARD_MAX_HEIGHT_FRACTION },
    ],
    [isUncapped, windowHeight],
  );
}

interface QuestionCardBodyProps extends QuestionFormCardProps {
  questions: QuestionFormQuestion[];
}

function givenOf(
  action: GivenQuestionAnswers["action"],
  picks: QuestionFormDraftState,
): GivenQuestionAnswers {
  return {
    kind: "questions",
    action,
    picks: draftFromQuestionForm({ ...picks, updatedAt: Date.now() }),
  };
}

function lockedActionOf(
  isLocked: boolean,
  given: GivenQuestionAnswers | null,
): GivenQuestionAnswers["action"] | null {
  return isLocked && given ? given.action : null;
}

// Each option is its own button, so one tap answers. Phones stack them full width.
function OneTapQuestionCard({
  permission,
  questions,
  onRespond,
  isLocked,
  isSending,
  given,
  notice,
  isUncapped,
}: QuestionCardBodyProps) {
  const { t } = useTranslation();
  const isMobile = useIsCompactFormFactor();
  const containerStyle = useCardContainerStyle(isUncapped);
  const givenOption = given?.action === "submit" ? given.picks.answers[0]?.selected[0] : undefined;
  const isDismissing = given?.action === "dismiss";
  const [question] = questions;
  const size = isMobile ? "md" : "sm";
  const dismissLabel = resolveDismissLabel(questions, t("common.actions.dismiss"));
  const actionsStyle = useMemo(
    () => [styles.oneTapActions, !isMobile && styles.oneTapActionsDesktop],
    [isMobile],
  );

  const handleAnswer = useCallback(
    (optIndex: number) => {
      if (isLocked) return;
      const selections = { 0: new Set([optIndex]) };
      onRespond(
        {
          behavior: "allow",
          updatedInput: {
            ...permission.request.input,
            answers: buildQuestionFormAnswers(questions, selections, {}),
            answerLists: buildQuestionFormAnswerLists(questions, selections, {}),
          },
        },
        givenOf("submit", { selections, otherTexts: {}, files: {} }),
      );
    },
    [isLocked, onRespond, permission.request.input, questions],
  );
  const handleDismiss = useCallback(() => {
    if (isLocked) return;
    onRespond(
      { behavior: "deny", message: "Dismissed by user" },
      givenOf("dismiss", { selections: {}, otherTexts: {}, files: {} }),
    );
  }, [isLocked, onRespond]);

  return (
    <View style={containerStyle} testID="question-form-card">
      <ScrollView
        style={styles.body}
        contentContainerStyle={styles.bodyContent}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        testID="question-form-body"
      >
        <QuestionText text={question.question} />
      </ScrollView>
      <View style={actionsStyle} accessibilityLabel={question.question}>
        {question.options.map((option, optIndex) => (
          <OneTapOptionButton
            key={option.label}
            optIndex={optIndex}
            label={option.label}
            size={size}
            isLocked={isLocked}
            isPicked={givenOption === optIndex}
            isSending={isSending}
            onAnswer={handleAnswer}
          />
        ))}
        <Button
          variant={isLocked && isDismissing ? "default" : "ghost"}
          size={size}
          leftIcon={X}
          onPress={handleDismiss}
          disabled={isLocked}
          loading={isSending && isDismissing}
          accessibilityLabel={dismissLabel}
          testID="question-form-dismiss"
        >
          {dismissLabel}
        </Button>
      </View>
      {notice}
    </View>
  );
}

export function QuestionFormCard(props: QuestionFormCardProps) {
  const { permission } = props;
  const outerOccurrence = useMarkdownOccurrenceContext();
  const occurrenceContext = useMemo(
    () => ({
      occurrenceKey:
        outerOccurrence.occurrenceKey ??
        createAssistantImageOccurrenceKey({
          agentId: permission.agentId,
          itemId: `question:${permission.request.id}`,
        }),
      itemTimestampMs: outerOccurrence.itemTimestampMs,
    }),
    [
      outerOccurrence.itemTimestampMs,
      outerOccurrence.occurrenceKey,
      permission.agentId,
      permission.request.id,
    ],
  );
  const questions = useMemo(
    () => parseQuestionFormQuestions(permission.request.input),
    [permission.request.input],
  );
  if (!questions) return null;
  return (
    <MarkdownOccurrenceContext.Provider value={occurrenceContext}>
      {isOneTapQuestion(questions) ? (
        <OneTapQuestionCard {...props} questions={questions} />
      ) : (
        <QuestionForm {...props} questions={questions} />
      )}
    </MarkdownOccurrenceContext.Provider>
  );
}

function QuestionForm({
  permission,
  questions,
  onRespond,
  isLocked,
  isSending,
  given,
  notice,
  client,
  onDraftChange,
  isUncapped,
}: QuestionCardBodyProps) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const isMobile = useIsCompactFormFactor();
  const containerStyle = useCardContainerStyle(isUncapped);

  // The button he tapped stands out, so he sees which answer goes out.
  const lockedAction = lockedActionOf(isLocked, given);
  // Picks start from the host's draft, so a box half filled on another device opens the same. An
  // answer that waits for its host shows what will go out.
  const [initial] = useState(() =>
    questionFormFromDraft(given?.picks ?? permission.request.draftAnswers),
  );
  const [selections, setSelections] = useState<Record<number, Set<number>>>(initial.selections);
  const [otherTexts, setOtherTexts] = useState<Record<number, string>>(initial.otherTexts);
  const [files, setFiles] = useState<QuestionFiles>(initial.files);
  const otherInputRef = useRef<EditingTextInputHandle | null>(null);
  const [activeQuestionIndex, setActiveQuestionIndex] = useState(() =>
    given ? questions.length - 1 : 0,
  );
  const activeIndexRef = useRef(0);
  activeIndexRef.current = activeQuestionIndex;
  const applyRemote = useCallback((next: QuestionFormDraftState) => {
    setSelections(next.selections);
    setOtherTexts(next.otherTexts);
    setFiles(next.files);
    // The editing surface owns its text and never replays state.
    otherInputRef.current?.replaceText(next.otherTexts[activeIndexRef.current] ?? "");
  }, []);
  const markEdited = useQuestionFormDraftSync({
    selections,
    otherTexts,
    files,
    remoteDraft: lockedAction ? undefined : permission.request.draftAnswers,
    onDraftChange,
    applyRemote,
  });
  // An upload can end after he moved to another question: the files go to the one they were
  // picked for, beside the files it holds by then.
  const addFiles = useCallback(
    (added: AgentPermissionDraftFile[]) => {
      setFiles((prev) => ({
        ...prev,
        [activeQuestionIndex]: [...(prev[activeQuestionIndex] ?? []), ...added].slice(
          0,
          MAX_ANSWER_FILES,
        ),
      }));
      markEdited();
    },
    [activeQuestionIndex, markEdited],
  );
  const removeActiveFile = useCallback(
    (fileId: string) => {
      setFiles((prev) => ({
        ...prev,
        [activeIndexRef.current]: (prev[activeIndexRef.current] ?? []).filter(
          (file) => file.id !== fileId,
        ),
      }));
      markEdited();
    },
    [markEdited],
  );

  const toggleOption = useCallback(
    (qIndex: number, optIndex: number, multiSelect: boolean) => {
      const current = selections[qIndex] ?? new Set<number>();
      const next = new Set(current);
      if (multiSelect) {
        if (next.has(optIndex)) {
          next.delete(optIndex);
        } else {
          next.add(optIndex);
        }
      } else if (next.has(optIndex)) {
        next.clear();
      } else {
        next.clear();
        next.add(optIndex);
      }

      setSelections((prev) => ({ ...prev, [qIndex]: next }));
      markEdited();

      // Single-select: an option and a custom answer replace each other, as in Claude Code.
      // Multi-select keeps both. The editing surface owns its text and never replays state,
      // so clearing state alone would leave stale text on screen that submit ignores;
      // clear the surface explicitly.
      if (!multiSelect && otherTexts[qIndex]) {
        setOtherTexts((prev) => {
          const nextTexts = { ...prev };
          delete nextTexts[qIndex];
          return nextTexts;
        });
        otherInputRef.current?.replaceText("");
      }
    },
    [markEdited, otherTexts, selections],
  );

  const setOtherText = useCallback(
    (qIndex: number, text: string) => {
      setOtherTexts((prev) => ({ ...prev, [qIndex]: text }));
      const multiSelect = questions[qIndex]?.multiSelect ?? false;
      if (!multiSelect && text.length > 0) {
        setSelections((prev) => {
          if (!prev[qIndex] || prev[qIndex].size === 0) return prev;
          return { ...prev, [qIndex]: new Set<number>() };
        });
      }
      markEdited();
    },
    [markEdited, questions],
  );

  const allAnswered = areQuestionsAnswered(questions, selections, otherTexts);
  const resolvedActiveQuestionIndex = Math.min(activeQuestionIndex, questions.length - 1);
  const activeQuestion = questions[resolvedActiveQuestionIndex];
  const activeQuestionAnswered = isQuestionAnswered(
    activeQuestion,
    resolvedActiveQuestionIndex,
    selections,
    otherTexts,
  );
  const isLastQuestion = resolvedActiveQuestionIndex === questions.length - 1;

  const handleSubmit = useCallback(() => {
    if (!allAnswered || isLocked) return;
    onRespond(
      {
        behavior: "allow",
        updatedInput: {
          ...permission.request.input,
          answers: buildQuestionFormAnswers(questions, selections, otherTexts, { files }),
          answerLists: buildQuestionFormAnswerLists(questions, selections, otherTexts, { files }),
        },
      },
      givenOf("submit", { selections, otherTexts, files }),
    );
  }, [
    questions,
    allAnswered,
    isLocked,
    selections,
    otherTexts,
    files,
    onRespond,
    permission.request.input,
  ]);

  // Send what I have (owner decision Q105): answered questions go as answered, the rest as
  // "No answer yet", so the agent goes on with what it has.
  const handleSendWhatIHave = useCallback(() => {
    if (isLocked) return;
    const extras = { files, fillUnanswered: NO_ANSWER_YET };
    onRespond(
      {
        behavior: "allow",
        updatedInput: {
          ...permission.request.input,
          answers: buildQuestionFormAnswers(questions, selections, otherTexts, extras),
          answerLists: buildQuestionFormAnswerLists(questions, selections, otherTexts, extras),
        },
      },
      givenOf("submit", { selections, otherTexts, files }),
    );
  }, [files, isLocked, onRespond, otherTexts, permission.request.input, questions, selections]);

  const handleDeny = useCallback(() => {
    if (!questions || isLocked) return;
    const dismissed = givenOf("dismiss", { selections, otherTexts, files });
    if (shouldSubmitEmptyOnDismiss(questions)) {
      onRespond(
        {
          behavior: "allow",
          updatedInput: {
            ...permission.request.input,
            answers: buildQuestionFormAnswers(questions, selections, otherTexts),
            answerLists: buildQuestionFormAnswerLists(questions, selections, otherTexts),
          },
        },
        dismissed,
      );
      return;
    }
    onRespond({ behavior: "deny", message: "Dismissed by user" }, dismissed);
  }, [files, questions, isLocked, onRespond, otherTexts, permission.request.input, selections]);

  const handleSelectQuestion = useCallback((index: number) => {
    setActiveQuestionIndex(index);
  }, []);

  const navIsAnswered = useCallback(
    (qIndex: number) => isQuestionAnswered(questions[qIndex], qIndex, selections, otherTexts),
    [questions, selections, otherTexts],
  );

  const handlePrimaryAction = useCallback(() => {
    if (!isLastQuestion) {
      if (!activeQuestionAnswered || isLocked) return;
      setActiveQuestionIndex((index) => Math.min(index + 1, questions.length - 1));
      return;
    }
    handleSubmit();
  }, [activeQuestionAnswered, handleSubmit, isLastQuestion, isLocked, questions.length]);

  const dismissButtonStyle = useCallback(
    ({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.actionButton,
      {
        backgroundColor: hovered ? theme.colors.surface2 : theme.colors.surface1,
        borderColor: theme.colors.borderAccent,
        opacity: lockedAction === "submit" ? 0.5 : 1,
      },
      pressed && styles.optionItemPressed,
    ],
    [lockedAction, theme.colors.surface2, theme.colors.surface1, theme.colors.borderAccent],
  );

  const pendingAction = isSending ? lockedAction : null;
  const primaryDisabled = isLocked || (isLastQuestion ? !allAnswered : !activeQuestionAnswered);
  const primaryActionLabel = isLastQuestion
    ? t("message.question.submit")
    : t("message.question.next");
  const submitButtonStyle = useCallback(
    ({ pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.actionButton,
      {
        backgroundColor: theme.colors.accent,
        borderColor: theme.colors.accent,
        opacity: primaryDisabled && !(isLastQuestion && lockedAction === "submit") ? 0.5 : 1,
      },
      pressed && !primaryDisabled ? styles.optionItemPressed : null,
    ],
    [isLastQuestion, lockedAction, primaryDisabled, theme.colors.accent],
  );

  // Single-select radios need a group; checkboxes are valid standalone.
  const optionsGroupAccessibility = useMemo(
    () =>
      !activeQuestion.multiSelect
        ? ({
            accessibilityRole: "radiogroup",
            accessibilityLabel: activeQuestion.question,
          } as const)
        : {},
    [activeQuestion],
  );
  const actionsContainerStyle = useMemo(
    () => [styles.actionsContainer, !isMobile && styles.actionsContainerDesktop],
    [isMobile],
  );
  const dismissActionTextStyle = useMemo(
    () => [styles.actionText, { color: theme.colors.foregroundMuted }],
    [theme.colors.foregroundMuted],
  );
  const submitActionTextColor = theme.colors.accentForeground;
  const submitActionTextStyle = useMemo(
    () => [styles.actionText, { color: submitActionTextColor }],
    [submitActionTextColor],
  );

  const dismissLabel = resolveDismissLabel(questions, t("common.actions.dismiss"));
  const selected = selections[resolvedActiveQuestionIndex] ?? new Set<number>();
  const otherText = otherTexts[resolvedActiveQuestionIndex] ?? "";
  const showTextInput = questionShowsTextInput(activeQuestion);
  const activeFiles = files[resolvedActiveQuestionIndex] ?? NO_FILES;
  const canSendWhatIHave =
    questions.length > 1 &&
    !allAnswered &&
    questions.some(
      (question, index) =>
        isQuestionAnswered(question, index, selections, otherTexts) ||
        (files[index]?.length ?? 0) > 0,
    );

  return (
    <View style={containerStyle} testID="question-form-card">
      <QuestionNav
        questions={questions}
        activeIndex={resolvedActiveQuestionIndex}
        isAnswered={navIsAnswered}
        onSelect={handleSelectQuestion}
      />
      <ScrollView
        key={resolvedActiveQuestionIndex}
        style={styles.body}
        contentContainerStyle={styles.bodyContent}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        testID="question-form-body"
      >
        <QuestionText text={activeQuestion.question} />

        <View key={activeQuestion.question} style={styles.questionBlock}>
          {activeQuestion.options.length > 0 ? (
            <View style={styles.optionsWrap} {...optionsGroupAccessibility}>
              {activeQuestion.options.map((opt, optIndex) => (
                <QuestionOptionRow
                  key={opt.label}
                  qIndex={resolvedActiveQuestionIndex}
                  optIndex={optIndex}
                  option={opt}
                  isSelected={selected.has(optIndex)}
                  multiSelect={activeQuestion.multiSelect}
                  isLocked={isLocked}
                  onToggle={toggleOption}
                />
              ))}
            </View>
          ) : null}
          {showTextInput ? (
            <QuestionOtherInput
              qIndex={resolvedActiveQuestionIndex}
              inputRef={otherInputRef}
              accessibilityLabel={activeQuestion.question}
              value={otherText}
              placeholder={getQuestionInputPlaceholder({
                question: activeQuestion,
                answerPlaceholder: t("message.question.answerPlaceholder"),
                otherPlaceholder: t("message.question.otherPlaceholder"),
              })}
              isLocked={isLocked}
              onChange={setOtherText}
              onSubmit={handlePrimaryAction}
            />
          ) : null}
          {client ? (
            <View style={styles.filesRow}>
              <AttachFilesButton
                client={client}
                files={activeFiles}
                onAdd={addFiles}
                testID={`question-form-attach-${resolvedActiveQuestionIndex}`}
              />
              <AnswerFileList files={activeFiles} onRemove={removeActiveFile} />
            </View>
          ) : null}
        </View>
      </ScrollView>

      {/* Outside the part that scrolls, which on a phone would hide it. */}
      {notice}

      <View style={actionsContainerStyle}>
        {canSendWhatIHave ? (
          <Button
            variant="secondary"
            disabled={isLocked}
            onPress={handleSendWhatIHave}
            testID="question-form-send-partial"
          >
            {t("message.question.sendWhatIHave")}
          </Button>
        ) : null}
        <Pressable
          style={dismissButtonStyle}
          onPress={handleDeny}
          disabled={isLocked}
          accessibilityRole="button"
          accessibilityLabel={dismissLabel}
          testID="question-form-dismiss"
        >
          {pendingAction === "dismiss" ? (
            <LoadingSpinner size="small" color={theme.colors.foregroundMuted} />
          ) : (
            <View style={styles.actionContent}>
              <X size={14} color={theme.colors.foregroundMuted} />
              <Text style={dismissActionTextStyle}>{dismissLabel}</Text>
            </View>
          )}
        </Pressable>

        <Pressable
          style={submitButtonStyle}
          onPress={handlePrimaryAction}
          disabled={primaryDisabled}
          accessibilityRole="button"
          accessibilityLabel={primaryActionLabel}
          testID="question-form-primary-action"
        >
          {pendingAction === "submit" ? (
            <LoadingSpinner size="small" color={theme.colors.accentForeground} />
          ) : (
            <View style={styles.actionContent}>
              <Check size={14} color={submitActionTextColor} />
              <Text style={submitActionTextStyle}>{primaryActionLabel}</Text>
            </View>
          )}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flexShrink: 1,
    padding: theme.spacing[3],
    borderRadius: theme.spacing[2],
    borderWidth: 1,
    gap: theme.spacing[3],
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
  },
  body: {
    flexShrink: 1,
    minHeight: 0,
    margin: -CONTROL_FOCUS_RING_EXTENT,
  },
  bodyContent: {
    gap: theme.spacing[3],
    padding: CONTROL_FOCUS_RING_EXTENT,
  },
  questionBlock: {
    gap: theme.spacing[2],
  },
  filesRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[1],
  },
  questionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingBottom: theme.spacing[1],
    flex: 1,
  },
  questionText: {
    flex: 1,
    minWidth: 0,
  },
  optionsWrap: {
    gap: theme.spacing[1],
  },
  questionNav: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[3],
  },
  questionNavButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    minHeight: 28,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
  },
  questionNavText: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
  },
  optionItem: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  optionItemPressed: {
    opacity: 0.9,
  },
  optionItemContent: {
    flex: 1,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
  },
  optionTextBlock: {
    flex: 1,
    gap: theme.spacing[1],
  },
  optionPreviewText: {
    lineHeight: 20,
  },
  selectionControl: {
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: theme.borderWidth[1],
    marginTop: 2, // optical-align 18px control to the 22px label first line
  },
  selectionControlCheckbox: {
    borderRadius: theme.borderRadius.base,
  },
  selectionControlRadio: {
    borderRadius: 999,
  },
  selectionRadioDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
  },
  actionsContainer: {
    gap: theme.spacing[2],
  },
  actionsContainerDesktop: {
    flexDirection: "row",
    justifyContent: "flex-start",
    alignItems: "center",
  },
  // Same inset as the question, so the buttons line up with the command's code block.
  oneTapActions: {
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
  },
  oneTapActionsDesktop: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
  },
  actionButton: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    borderWidth: theme.borderWidth[1],
  },
  actionContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  actionText: {
    fontSize: theme.fontSize.base,
  },
}));
