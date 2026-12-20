import { memo, useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { isQuestionHeld } from "@getpaseo/protocol/question-hold";
import { Button } from "@/components/ui/button";
import { ComposerTrackPill, type ComposerTrackPillSegment } from "@/composer/tracks";
import { resolveSendNowBehavior } from "@/composer/input/state";
import { useToast } from "@/contexts/toast-context";
import { useAppSettings } from "@/hooks/use-settings";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { recordTap } from "@/usage-store/taps";
import { buildAnswerMessage, isQuestionAnswered } from "./answer-message";
import { CopyAnswersButton } from "./copy-answers-button";
import { QuestionCard, useOpenQuestionAnswers } from "./question-card";
import { sendQuestionAnswers } from "./send-answers";

/** Labels the pill names before it stops listing them. */
const PILL_LABEL_LIMIT = 3;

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
 * "3 on hold · reason" pill. The panel lists held questions in gray under the cards.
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
  const { open, held } = useMemo(
    () => ({
      open: questions.filter((question) => !isQuestionHeld(question)),
      held: questions.filter(isQuestionHeld),
    }),
    [questions],
  );
  const segments = useMemo((): ComposerTrackPillSegment[] => {
    if (open.length === 0) {
      const reason = latestHoldReason(held);
      const count = t("questions.heldPill", { count: held.length });
      return [{ bucket: "done", text: reason ? `${count} · ${reason}` : count }];
    }
    const labels = open.flatMap((question) => (question.label ? [question.label] : []));
    const shown = labels.slice(0, PILL_LABEL_LIMIT);
    const tail = labels.length > shown.length ? " · …" : "";
    const text = [t("questions.pill", { count: open.length }), ...shown].join(" · ") + tail;
    return [{ bucket: "needs_input", text }];
  }, [held, open, t]);

  if (questions.length === 0) return null;
  return (
    <ComposerTrackPill
      segments={segments}
      panelTitle={open.length > 0 ? t("questions.panelTitle") : t("questions.heldPanelTitle")}
      testID="open-questions-pill"
      accessibilityLabel={
        open.length > 0
          ? t("questions.pill", { count: open.length })
          : t("questions.heldPill", { count: held.length })
      }
    >
      {open.length > 0 ? (
        <OpenQuestionsPanel
          serverId={serverId}
          agentId={agentId}
          questions={open}
          answers={answers}
        >
          <HeldQuestionsList questions={held} />
        </OpenQuestionsPanel>
      ) : (
        <View style={styles.panel} testID="open-questions-panel">
          <HeldQuestionsList questions={held} />
        </View>
      )}
    </ComposerTrackPill>
  );
});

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
  answers,
  children,
}: {
  serverId: string;
  agentId: string;
  questions: readonly AgentOpenQuestion[];
  answers: ReadonlyMap<string, AgentQuestionAnswer>;
  /** Shown under the cards, above Send: the held questions. */
  children?: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  const toast = useToast();
  const client = useHostRuntimeClient(serverId);
  const { settings } = useAppSettings();
  const [sending, setSending] = useState(false);
  const answeredCount = questions.filter((question) =>
    isQuestionAnswered(answers.get(question.id)),
  ).length;

  const handleSend = useCallback(() => {
    if (!client) return;
    recordTap("questions_send");
    setSending(true);
    sendQuestionAnswers({
      client,
      serverId,
      agentId,
      questions,
      answerFor: (question) => answers.get(question.id),
      activeTurnBehavior: resolveSendNowBehavior(settings),
    })
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : t("questions.sendFailed"));
      })
      .finally(() => setSending(false));
  }, [agentId, answers, client, questions, serverId, settings, t, toast]);

  const getCopyText = useCallback(
    () => buildAnswerMessage(questions, (question) => answers.get(question.id))?.text ?? null,
    [answers, questions],
  );

  return (
    <View style={styles.panel} testID="open-questions-panel">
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
      <View style={styles.footer}>
        <Text style={styles.footerText} testID="open-questions-summary">
          {t("questions.summary", {
            answered: answeredCount,
            total: questions.length,
            open: questions.length - answeredCount,
          })}
        </Text>
        <View style={styles.footerActions}>
          <CopyAnswersButton
            getText={getCopyText}
            disabled={answeredCount === 0}
            testID="open-questions-copy"
          />
          <Button
            variant="default"
            size="sm"
            disabled={answeredCount === 0 || !client}
            loading={sending}
            onPress={handleSend}
            testID="open-questions-send"
          >
            {t("questions.send", { count: answeredCount })}
          </Button>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  panel: {
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingTop: theme.spacing[1],
  },
  footerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  footerText: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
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
