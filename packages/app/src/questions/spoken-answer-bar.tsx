import { useLayoutEffect, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { DictationOverlay } from "@/components/dictation-controls";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { dictationStore } from "@/dictation";
import { useDictation } from "@/hooks/use-dictation";
import { useStableEvent } from "@/hooks/use-stable-event";
import { landSpokenWords, spokenAnswerTarget } from "./spoken-answer";

/** The message box's recording bar, in the place of a question's field while he speaks to it. */
export function SpokenAnswerBar({
  serverId,
  agentId,
  questionId,
  onLanded,
}: {
  serverId: string;
  agentId: string;
  questionId: string;
  /** The words are in the answer; `text` is all it holds now. */
  onLanded?: (text: string) => void;
}): ReactElement {
  const target = spokenAnswerTarget({ serverId, agentId, questionId });
  // It starts nothing, so it mutes nothing.
  const dictation = useDictation({ target, serverId, muteAudioWhileDictating: false });
  const isOnScreen = useRetainedPanelActive();
  const receiveTranscript = useStableEvent((words: string) => {
    const text = landSpokenWords(target, words, { isCardShown: true });
    if (text !== null) onLanded?.(text);
  });
  useLayoutEffect(
    () => dictationStore.attachComposer(target, { isOnScreen, receiveTranscript }),
    [isOnScreen, receiveTranscript, target],
  );
  return (
    <DictationOverlay
      place="field"
      volume={dictation.volume}
      duration={dictation.duration}
      status={dictation.status}
      failureReason={dictation.failureReason}
      onCancel={dictation.cancelDictation}
      onAccept={dictation.confirmDictation}
      onRetry={dictation.retryDictation}
      onSaveRecording={dictation.canSaveRecording ? dictation.saveDictationRecording : undefined}
      onDiscard={dictation.cancelDictation}
    />
  );
}

/**
 * Stands in for the card of a question that went away while he spoke to it: he can finish, or try
 * a failed recording again, and is told where the words go.
 */
export function GoneQuestionCard({
  serverId,
  agentId,
  question,
  heading,
}: {
  serverId: string;
  agentId: string;
  question: AgentOpenQuestion;
  heading: string;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.card} testID={`open-question-${question.id}-gone`}>
      <Text style={styles.title}>{heading}</Text>
      <Text style={styles.note}>{t("questions.closedWhileSpeaking")}</Text>
      <SpokenAnswerBar serverId={serverId} agentId={agentId} questionId={question.id} />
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
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
