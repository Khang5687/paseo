import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Text, View, type GestureResponderEvent } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Mic from "lucide-react-native/icons/mic";
import { useTranslation } from "react-i18next";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import type { AudioCaptureStartFailure } from "@/audio";
import {
  controlSizingForLayout,
  toolbarGlyphColor,
  toolbarGlyphsFor,
  toolbarGlyphTone,
} from "@/components/ui/control-geometry";
import { InlineActionButton } from "@/components/ui/form-field";
import { closeKeyboard } from "@/components/ui/keyboard-dismiss";
import { useShowInTrack } from "@/composer/track-scroll";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useToast } from "@/contexts/toast-context";
import { useVoiceRuntimeOptional } from "@/contexts/voice-context";
import { hasFinePointer } from "@/hooks/pointer-capabilities";
import { useIsDictationReady } from "@/hooks/use-is-dictation-ready";
import { useAppSettings } from "@/hooks/use-settings";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { recordTap } from "@/usage-store/taps";
import { resolveVoiceUnavailableMessage } from "@/utils/server-info-capabilities";
import { AnswerField } from "./answer-field";
import { restoreSpokenAnswers, startSpokenAnswer } from "./spoken-answer";
import { SpokenAnswerBar } from "./spoken-answer-bar";

/**
 * Where he answers in his own words: typed in the field, or spoken with the mic at its end, which
 * is the message box's. The recording takes the field's place, and its words land in the field.
 */
export function AnswerBox({
  serverId,
  agentId,
  question,
  isSpeaking,
  onSpoken,
  opensToType,
  ...field
}: {
  serverId: string;
  agentId: string;
  question: AgentOpenQuestion;
  /** A recording for this question runs, is being written out or waits on Retry. */
  isSpeaking: boolean;
  /** Spoken words are in the answer. */
  onSpoken: () => void;
  /** The box came up because he asked to write in it. */
  opensToType: boolean;
} & Omit<Parameters<typeof AnswerField>[0], "trailing" | "startsFocused">): ReactElement {
  const { t } = useTranslation();
  const toast = useToast();
  const voiceRuntime = useVoiceRuntimeOptional();
  const { settings } = useAppSettings();
  const isReady = useIsDictationReady({ serverId });
  const [startError, setStartError] = useState<AudioCaptureStartFailure | null>(null);
  const [startsFocused, setStartsFocused] = useState<"no" | "if-free" | "always">(
    opensToType ? "always" : "no",
  );
  useEffect(() => void restoreSpokenAnswers(), []);
  // The recording is taller than the field, and so are the words that take its place.
  const placeRef = useRef<View>(null);
  const hasSpokenRef = useRef(false);
  const showInTrack = useShowInTrack();
  useEffect(() => {
    hasSpokenRef.current ||= isSpeaking;
    if (!hasSpokenRef.current || !placeRef.current) return;
    return showInTrack(placeRef.current);
  }, [isSpeaking, showInTrack]);

  const muteOutput = settings.muteAudioWhileDictating;
  const handleSpeak = useCallback(() => {
    const unavailable = voiceRuntime?.getSnapshot().isVoiceMode
      ? t("questions.voiceModeOn")
      : resolveVoiceUnavailableMessage({
          serverInfo: useSessionStore.getState().sessions[serverId]?.serverInfo,
          mode: "dictation",
        });
    if (unavailable) {
      toast.error(unavailable);
      return;
    }
    recordTap("voice_dictation_start");
    setStartError(null);
    // With a mouse the cursor comes back for Enter; by touch it would raise the keyboard.
    setStartsFocused(hasFinePointer() ? "if-free" : "no");
    // Android leaves it up, with nothing to type in, when the field with the cursor goes away.
    closeKeyboard();
    void startSpokenAnswer({ serverId, agentId, question, muteOutput }).then(setStartError);
  }, [agentId, muteOutput, question, serverId, t, toast, voiceRuntime]);

  const { about, testID } = field;
  const mic = useMemo(
    () => (
      <AnswerMic
        label={`${t("composer.voice.startDictation")}: ${about}`}
        disabled={!isReady}
        onPress={handleSpeak}
        testID={`${testID}-mic`}
      />
    ),
    [about, handleSpeak, isReady, t, testID],
  );

  return (
    <>
      <View ref={placeRef} collapsable={false}>
        {isSpeaking ? (
          <SpokenAnswerBar
            serverId={serverId}
            agentId={agentId}
            questionId={question.id}
            onLanded={onSpoken}
          />
        ) : (
          <AnswerField {...field} trailing={mic} startsFocused={startsFocused} />
        )}
      </View>
      {startError && !isSpeaking ? (
        <Text accessibilityRole="alert" style={styles.startError}>
          {t(`message.dictation.${startError}`)}
        </Text>
      ) : null}
    </>
  );
}

function AnswerMic({
  label,
  disabled,
  onPress,
  testID,
}: {
  label: string;
  disabled: boolean;
  onPress: () => void;
  testID: string;
}): ReactElement {
  const glyph = toolbarGlyphsFor(controlSizingForLayout(useIsCompactFormFactor())).icon;
  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      // The field around it takes a press as a wish to type.
      event.stopPropagation();
      onPress();
    },
    [onPress],
  );
  return (
    <View style={[styles.mic, disabled && styles.micDisabled]}>
      <InlineActionButton
        size="sm"
        onPress={handlePress}
        disabled={disabled}
        accessibilityLabel={label}
        hitSlop={MIC_HIT_SLOP}
        testID={testID}
      >
        <ThemedMic
          size={glyph.size}
          strokeWidth={glyph.strokeWidth}
          uniProps={
            toolbarGlyphTone(glyph, false) === "foreground" ? foregroundMapping : mutedMapping
          }
        />
      </InlineActionButton>
    </View>
  );
}

/** The field is lower than a finger wants: 32 + 6 + 6 is a full touch target. */
const MIC_HIT_SLOP = 6;

const ThemedMic = withUnistyles(Mic);
const foregroundMapping = (theme: Theme) => ({ color: toolbarGlyphColor(theme, "foreground") });
const mutedMapping = (theme: Theme) => ({ color: toolbarGlyphColor(theme, "muted") });

const styles = StyleSheet.create((theme) => ({
  // Beside the last line of a longer answer, where he goes on.
  mic: {
    alignSelf: "flex-end",
    flexShrink: 0,
  },
  micDisabled: {
    opacity: 0.5,
  },
  startError: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
  },
}));
