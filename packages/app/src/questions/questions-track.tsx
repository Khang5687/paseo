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
  type RefObject,
} from "react";
import { Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { isQuestionHeld } from "@getpaseo/protocol/question-hold";
import { ComposerTrackScroll, type TrackScrollHandle } from "@/composer/track-scroll";
import { ComposerTrackPill, type ComposerTrackPillSegment } from "@/composer/tracks";
import type { SendPress } from "@/composer/send-to-chat";
import { Button } from "@/components/ui/button";
import { MovedPressGuard } from "@/components/ui/moved-press-guard";
import { useToast } from "@/contexts/toast-context";
import { dictationStore, selectDictation } from "@/dictation";
import { hasFinePointer } from "@/hooks/pointer-capabilities";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useEnclosingPaneFocus } from "@/panels/pane-context";
import { recordTap } from "@/usage-store/taps";
import { useWaitingBox } from "@/waiting-focus";
import { buildAnswerMessage, isQuestionAnswered, openQuestionsPillText } from "./answer-message";
import { AllPicksButton } from "./all-picks-button";
import { answerKey, readAnswerOnCard } from "./answer-store";
import { AnswersFooter } from "./answers-footer";
import { useAnswersInMessageBox } from "./in-message-box";
import { moveAnswersToMessageBox, showMessageBox } from "./message-box";
import { focusFirstOpenAnswer } from "./move-on";
import { QuestionCard, questionHeading, useOpenQuestionAnswers } from "./question-card";
import { useQuestionPanel } from "./question-panel";
import { hostReadsGoWithPick } from "./host-reads-go-with-pick";
import { sendQuestionAnswers } from "./send-answers";
import {
  restoreSpokenAnswers,
  spokenAnswerKey,
  useQuestionsGoneWhileSpeaking,
} from "./spoken-answer";
import { GoneQuestionCard } from "./spoken-answer-bar";
import { listAgentPicks, takePicks } from "./take-picks";

/** How long a card he was brought to is marked. */
const LIT_MS = 700;
const LIT_FADE_MS = 500;

/** The card the panel opens at. Another object brings the open panel to its card again. */
interface CardToShow {
  questionId: string;
}

/** The card he was last brought to. The count lets its mark start again on the same card. */
interface LitCard extends CardToShow {
  count: number;
}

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
          cardToShow={panel.cardToShow}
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

/**
 * The panel, which "Go to what waits for me" opens with the cursor in the first open answer, and a
 * tap on a question in the chat opens at its card.
 */
function usePanelForKeyboard({ serverId, agentId }: { serverId: string; agentId: string }) {
  const [open, setOpenState] = useState(false);
  const [startsInAnswer, setStartsInAnswer] = useState(false);
  const [cardToShow, setCardToShow] = useState<CardToShow | null>(null);
  const setOpen = useCallback((next: boolean) => {
    setStartsInAnswer(false);
    setCardToShow(null);
    setOpenState(next);
  }, []);
  const openAt = useCallback((questionId: string) => {
    setStartsInAnswer(false);
    setCardToShow({ questionId });
    setOpenState(true);
  }, []);
  const openRef = useRef(open);
  useLayoutEffect(() => {
    openRef.current = open;
  }, [open]);
  const isInteractive = useEnclosingPaneFocus()?.isInteractive ?? false;
  useQuestionPanel({ serverId, agentId, isInteractive, openAt });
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
              setCardToShow(null);
              setOpenState(true);
            },
            hasFocus: () => openRef.current,
          }
        : null,
    [agentId, isInteractive, serverId],
  );
  useWaitingBox(box);
  const close = useCallback(() => setOpen(false), [setOpen]);
  return { open, setOpen, close, startsInAnswer, cardToShow };
}

/** Brings the list to a card and marks it, and goes on to the next one without an answer. */
function useCardJumps(
  cardToShow: CardToShow | null,
  { all, open }: { all: readonly AgentOpenQuestion[]; open: readonly AgentOpenQuestion[] },
) {
  const scrollRef = useRef<TrackScrollHandle>(null);
  const cards = useRef(new Map<string, View>());
  const [lit, setLit] = useState<LitCard | null>(null);
  const reducedMotion = useReducedMotion();

  const show = useStableEvent((card: CardToShow, animated: boolean) => {
    const view = cards.current.get(card.questionId);
    if (!view) return;
    scrollRef.current?.showAtTop(view, { animated: animated && !reducedMotion });
    setLit((last) => ({ ...card, count: (last?.count ?? 0) + 1 }));
  });
  const hasShown = useRef(false);
  useEffect(() => {
    // The panel opens with the card in its place; one that is open already goes there.
    if (cardToShow) show(cardToShow, hasShown.current);
    hasShown.current = true;
  }, [cardToShow, show]);

  const goToNextOpen = useStableEvent(async () => {
    const scroll = scrollRef.current;
    if (!scroll || open.length === 0) return;
    let next: AgentOpenQuestion | undefined;
    if (lit && scroll.isWhereShown()) {
      const from = all.findIndex(({ id }) => id === lit.questionId);
      next = open.find((question) => all.indexOf(question) > from);
    } else {
      const views = open.flatMap(({ id }) => cards.current.get(id) ?? []);
      const view = await scroll.findUnderTop(views);
      next = open.find(({ id }) => view && cards.current.get(id) === view);
    }
    show({ questionId: (next ?? open[0]).id }, true);
  });

  return { scrollRef, cards, lit, goToNextOpen };
}

/** A card's place in the list, with a mark that fades when he was brought to it. */
function CardPlace({
  questionId,
  cards,
  lit,
  children,
}: {
  questionId: string;
  cards: RefObject<Map<string, View>>;
  lit: LitCard | null;
  children: ReactNode;
}): ReactElement {
  const setView = useCallback(
    (view: View | null) => {
      if (view) cards.current.set(questionId, view);
      else cards.current.delete(questionId);
    },
    [cards, questionId],
  );
  return (
    <View ref={setView} collapsable={false}>
      {children}
      {lit?.questionId === questionId ? (
        <Animated.View
          key={lit.count}
          style={motionStyles.lit}
          pointerEvents="none"
          testID={`open-question-${questionId}-lit`}
        >
          <View style={styles.litRing} />
        </Animated.View>
      ) : null}
    </View>
  );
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
  cardToShow,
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
  cardToShow: CardToShow | null;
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
  const stayOpen = questions.filter(
    (question) => !moved.includes(question) && !isQuestionAnswered(answers.get(question.id)),
  );
  const { scrollRef, cards, lit, goToNextOpen } = useCardJumps(cardToShow, {
    all: questions,
    open: stayOpen,
  });

  const picks = useMemo(
    () => listAgentPicks({ serverId, agentId }, questions, (question) => answers.get(question.id)),
    [agentId, answers, questions, serverId],
  );
  // One question, one tap: Send takes its pick, unless he is speaking an answer of his own.
  const only = total === 1 && answeredCount === 0 && picks.length === 1 ? picks[0] : null;
  const isSpeaking = useStore(dictationStore, (state) =>
    only
      ? selectDictation(state, spokenAnswerKey({ serverId, agentId, questionId: only.question.id }))
          .status.kind !== "idle"
      : false,
  );
  const pickToSend = isSpeaking ? null : only;

  const sendsTo = useMemo(() => [{ serverId, agentId }], [agentId, serverId]);
  const handleSend = useCallback(
    (press: SendPress) => {
      recordTap("questions_send");
      setSending(true);
      // On the card first, so a Send that fails or is taken back leaves the pick there.
      if (pickToSend) takePicks([pickToSend]);
      sendQuestionAnswers({
        serverId,
        agentId,
        // This one only: an answer in the message box still stands on its card.
        questions: pickToSend ? [pickToSend.question] : questions,
        answerFor: (question) =>
          pickToSend ? readAnswerOnCard({ serverId, agentId, question }) : answers.get(question.id),
        press,
      })
        .catch((error: unknown) =>
          toast.error(error instanceof Error ? error.message : t("questions.sendFailed")),
        )
        .finally(() => setSending(false));
    },
    [agentId, answers, pickToSend, questions, serverId, t, toast],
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

  let sendLabel = t("questions.sendNothing");
  if (pickToSend) sendLabel = t("questions.sendPick");
  else if (answeredCount > 0) sendLabel = t("questions.send", { count: answeredCount });

  return (
    <MovedPressGuard style={styles.body}>
      <ComposerTrackScroll
        ref={scrollRef}
        contentStyle={styles.panel}
        testID="open-questions-panel"
      >
        {questions.map((question) => (
          <CardPlace key={question.id} questionId={question.id} cards={cards} lit={lit}>
            <QuestionCard
              serverId={serverId}
              agentId={agentId}
              question={question}
              answer={answers.get(question.id)}
            />
          </CardPlace>
        ))}
        {children}
      </ComposerTrackScroll>
      {total > 0 ? (
        <AnswersFooter
          summary={t("questions.summary", { answered: answeredCount, total })}
          stayOpen={t("questions.stayOpen", { open: stayOpen.length })}
          onNextOpen={total > 1 && stayOpen.length > 0 ? goToNextOpen : undefined}
          sendLabel={sendLabel}
          canSend={answeredCount > 0 || pickToSend !== null}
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

// Plain styles: Reanimated's views must not carry theme-driven ones (docs/unistyles.md).
const motionStyles = {
  lit: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    animationName: { to: { opacity: 0 } },
    animationDuration: LIT_FADE_MS,
    animationDelay: LIT_MS,
    animationTimingFunction: "ease",
    animationFillMode: "forwards",
  },
} as const;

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
  litRing: {
    flex: 1,
    borderRadius: theme.borderRadius.md,
    borderWidth: 2,
    borderColor: theme.colors.accent,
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
