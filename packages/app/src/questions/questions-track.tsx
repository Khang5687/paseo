import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { isQuestionHeld } from "@getpaseo/protocol/question-hold";
import { ComposerTrackScroll } from "@/composer/track-scroll";
import { ComposerTrackPill, type ComposerTrackPillSegment } from "@/composer/tracks";
import type { SendPress } from "@/composer/send-to-chat";
import { Button } from "@/components/ui/button";
import { MovedPressGuard } from "@/components/ui/moved-press-guard";
import { useToast } from "@/contexts/toast-context";
import { hasFinePointer } from "@/hooks/pointer-capabilities";
import { useEnclosingPaneFocus } from "@/panels/pane-context";
import { recordTap } from "@/usage-store/taps";
import { useWaitingBox } from "@/waiting-focus";
import { buildAnswerMessage, isQuestionAnswered, openQuestionsPillText } from "./answer-message";
import { AllPicksButton } from "./all-picks-button";
import { answerKey } from "./answer-store";
import { AnswersFooter } from "./answers-footer";
import { useAnswersInMessageBox } from "./in-message-box";
import { moveAnswersToMessageBox, showMessageBox } from "./message-box";
import { focusFirstOpenAnswer } from "./move-on";
import { QuestionCard, questionHeading, useOpenQuestionAnswers } from "./question-card";
import { hostReadsGoWithPick } from "./host-reads-go-with-pick";
import { sendQuestionAnswers } from "./send-answers";
import { restoreSpokenAnswers, useQuestionsGoneWhileSpeaking } from "./spoken-answer";
import { GoneQuestionCard } from "./spoken-answer-bar";
import { listAgentPicks } from "./take-picks";

/** The newest hold's reason: what the held questions wait on now. */
function latestHoldReason(held: readonly AgentOpenQuestion[]): string {
  let latest: AgentOpenQuestion["hold"];
  for (const question of held) {
    if (question.hold && (!latest || question.hold.heldAt >= latest.heldAt)) latest = question.hold;
  }
  return latest?.reason ?? "";
}

/**
 * The bar above the composer that lists the chat's open ❓ questions (owner decisions Q109, Q122,
 * Q123). Tapping it opens every card in one panel; one Send answers all the answered cards in
 * one message, and the skipped ones stay open. Questions the agent put on hold (Q244) are not
 * cards: the purple pill counts only the others, and a chat with only held ones shows a gray
 * "3 on hold · reason" pill. The panel lists held questions in gray under the cards. A card whose
 * answer stands in the message box is one line there, and the pill counts it only when no other is
 * left.
 */
export const OpenQuestionsTrack = memo(function OpenQuestionsTrack({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string;
}): ReactElement | null {
  const { t } = useTranslation();
  const { questions, answers } = useOpenQuestionAnswers(serverId, agentId);
  const gone = useQuestionsGoneWhileSpeaking(serverId, agentId);
  // Also in a chat with no open question: what he said may belong to one that closed meanwhile.
  useEffect(() => void restoreSpokenAnswers(), []);
  const panel = usePanelForKeyboard({ serverId, agentId });
  const { open, held } = useMemo(
    () => ({
      open: questions.filter((question) => !isQuestionHeld(question)),
      held: questions.filter(isQuestionHeld),
    }),
    [questions],
  );
  const answerFor = (question: AgentOpenQuestion) => answers.get(question.id);
  const movedKeys = useAnswersInMessageBox();
  const moved = useMemo(
    () => open.filter(({ id }) => movedKeys.has(answerKey(serverId, agentId, id))),
    [agentId, movedKeys, open, serverId],
  );
  // One he still speaks to waits for him like an open one.
  const waiting = [...open.filter((question) => !moved.includes(question)), ...gone];
  const hasWaiting = waiting.length > 0;
  const openText = openQuestionsPillText(waiting, answerFor, t);
  const sharedText = openQuestionsPillText(waiting, answerFor, t, { isShort: true });
  const segments = useMemo((): ComposerTrackPillSegment[] => {
    if (!hasWaiting && moved.length > 0) {
      const labels = moved.flatMap((question) => question.label ?? []);
      return [{ bucket: "done", text: [t("questions.inMessageBox"), ...labels].join(" · ") }];
    }
    if (!hasWaiting) {
      const reason = latestHoldReason(held);
      const count = t("questions.heldPill", { count: held.length });
      return [{ bucket: "done", text: reason ? `${count} · ${reason}` : count }];
    }
    return [{ bucket: "needs_input", text: openText, shared: { text: sharedText } }];
  }, [hasWaiting, held, moved, openText, sharedText, t]);

  if (questions.length === 0 && gone.length === 0) return null;
  const notAnswerable = (
    <>
      {gone.map((question) => (
        <GoneQuestionCard
          key={question.id}
          serverId={serverId}
          agentId={agentId}
          question={question}
          heading={questionHeading(question)}
        />
      ))}
      <HeldQuestionsList questions={held} />
    </>
  );
  return (
    <ComposerTrackPill
      segments={segments}
      panelTitle={open.length > 0 ? t("questions.panelTitle") : t("questions.heldPanelTitle")}
      testID="open-questions-pill"
      accessibilityLabel={hasWaiting ? openText : segments[0].text}
      ownScroll
      open={panel.open}
      onOpenChange={panel.setOpen}
      startsInField={panel.startsInAnswer}
    >
      {open.length > 0 ? (
        <OpenQuestionsPanel
          serverId={serverId}
          agentId={agentId}
          questions={open}
          moved={moved}
          answers={answers}
          startsInAnswer={panel.startsInAnswer}
          onClose={panel.close}
        >
          {notAnswerable}
        </OpenQuestionsPanel>
      ) : (
        <ComposerTrackScroll contentStyle={styles.panel} testID="open-questions-panel">
          {notAnswerable}
        </ComposerTrackScroll>
      )}
    </ComposerTrackPill>
  );
});

/** The panel, which "Go to what waits for me" opens with the cursor in the first open answer. */
function usePanelForKeyboard({ serverId, agentId }: { serverId: string; agentId: string }) {
  const [open, setOpenState] = useState(false);
  const [startsInAnswer, setStartsInAnswer] = useState(false);
  const setOpen = useCallback((next: boolean) => {
    setStartsInAnswer(false);
    setOpenState(next);
  }, []);
  const openRef = useRef(open);
  useLayoutEffect(() => {
    openRef.current = open;
  }, [open]);
  const isInteractive = useEnclosingPaneFocus()?.isInteractive ?? false;
  // The next press leaves for another chat, and the panel is drawn over every chat.
  useEffect(() => {
    if (!isInteractive) setOpen(false);
  }, [isInteractive, setOpen]);
  const box = useMemo(
    () =>
      isInteractive
        ? {
            serverId,
            agentId,
            kind: "questions" as const,
            focus: () => {
              // By touch the on-screen keyboard would cover the cards.
              setStartsInAnswer(hasFinePointer());
              setOpenState(true);
            },
            hasFocus: () => openRef.current,
          }
        : null,
    [agentId, isInteractive, serverId],
  );
  useWaitingBox(box);
  const close = useCallback(() => setOpen(false), [setOpen]);
  return { open, setOpen, close, startsInAnswer };
}

/** Held questions in gray: not answerable here until the agent asks them again. */
function HeldQuestionsList({
  questions,
}: {
  questions: readonly AgentOpenQuestion[];
}): ReactElement | null {
  const { t } = useTranslation();
  if (questions.length === 0) return null;
  return (
    <View style={styles.heldList} testID="held-questions-list">
      <Text style={styles.heldHeading}>{t("questions.heldHeading")}</Text>
      {questions.map((question) => (
        <View key={question.id} style={styles.heldRow} testID={`held-question-${question.id}`}>
          <Text style={styles.heldTitle} numberOfLines={2}>
            {question.label ? `${question.label} · ${question.title}` : question.title}
          </Text>
          {question.hold?.reason ? (
            <Text style={styles.heldReason} numberOfLines={2}>
              {question.hold.reason}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

function OpenQuestionsPanel({
  serverId,
  agentId,
  questions,
  moved,
  answers,
  startsInAnswer,
  onClose,
  children,
}: {
  serverId: string;
  agentId: string;
  questions: readonly AgentOpenQuestion[];
  /** Those whose answers stand in the message box. */
  moved: readonly AgentOpenQuestion[];
  answers: ReadonlyMap<string, AgentQuestionAnswer>;
  /** Opened by the keyboard: the cursor goes to the first question he has not answered. */
  startsInAnswer: boolean;
  onClose: () => void;
  /** Shown under the cards, and scrolls with them: questions no card answers. */
  children?: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  const toast = useToast();
  const [sending, setSending] = useState(false);
  const footerRef = useRef<View>(null);
  useEffect(() => {
    if (startsInAnswer) focusFirstOpenAnswer(footerRef.current);
  }, [startsInAnswer]);
  const answeredCount = questions.filter((question) =>
    isQuestionAnswered(answers.get(question.id)),
  ).length;
  const total = questions.length - moved.length;

  const picks = useMemo(
    () => listAgentPicks({ serverId, agentId }, questions, (question) => answers.get(question.id)),
    [agentId, answers, questions, serverId],
  );

  const sendsTo = useMemo(() => [{ serverId, agentId }], [agentId, serverId]);
  const handleSend = useCallback(
    (press: SendPress) => {
      recordTap("questions_send");
      setSending(true);
      sendQuestionAnswers({
        serverId,
        agentId,
        questions,
        answerFor: (question) => answers.get(question.id),
        press,
      })
        .catch((error: unknown) =>
          toast.error(error instanceof Error ? error.message : t("questions.sendFailed")),
        )
        .finally(() => setSending(false));
    },
    [agentId, answers, questions, serverId, t, toast],
  );

  const handleMove = useCallback(() => {
    void moveAnswersToMessageBox({
      serverId,
      agentId,
      questions,
      answerFor: (question) => answers.get(question.id),
    }).then((isMoved) => {
      if (!isMoved) return undefined;
      onClose();
      return showMessageBox(serverId, agentId);
    });
  }, [agentId, answers, onClose, questions, serverId]);

  const getCopyText = useCallback(
    () =>
      buildAnswerMessage(
        questions,
        (question) => answers.get(question.id),
        hostReadsGoWithPick(serverId),
      )?.text ?? null,
    [answers, questions, serverId],
  );

  return (
    <MovedPressGuard style={styles.body}>
      <ComposerTrackScroll contentStyle={styles.panel} testID="open-questions-panel">
        {questions.map((question) => (
          <QuestionCard
            key={question.id}
            serverId={serverId}
            agentId={agentId}
            question={question}
            answer={answers.get(question.id)}
          />
        ))}
        {children}
      </ComposerTrackScroll>
      {total > 0 ? (
        <AnswersFooter
          summary={t("questions.summary", {
            answered: answeredCount,
            total,
            open: total - answeredCount,
          })}
          sendLabel={t("questions.send", { count: answeredCount })}
          sendsTo={sendsTo}
          getCopyText={getCopyText}
          answered={answeredCount}
          sending={sending}
          onSend={handleSend}
          style={styles.footer}
          ids="open-questions"
          rowRef={footerRef}
        >
          <AllPicksButton questions={questions} picks={picks} testID="open-questions-all-picks" />
          <Button
            variant="secondary"
            size="sm"
            disabled={answeredCount === 0 || sending}
            onPress={handleMove}
            testID="open-questions-to-box"
          >
            {t("questions.toMessageBox")}
          </Button>
        </AnswersFooter>
      ) : null}
    </MovedPressGuard>
  );
}

const styles = StyleSheet.create((theme) => ({
  // As the scroll view in it: a sheet reads a body that stops short as one with its own height.
  body: {
    flexGrow: 1,
    flexShrink: 1,
    minHeight: 0,
  },
  panel: {
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
  footer: {
    flexShrink: 0,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  heldList: {
    gap: theme.spacing[1],
  },
  heldHeading: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  heldRow: {
    gap: 2,
    paddingVertical: theme.spacing[1],
  },
  heldTitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  heldReason: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
