import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import Mic from "lucide-react-native/icons/mic";
import MicOff from "lucide-react-native/icons/mic-off";
import Moon from "lucide-react-native/icons/moon";
import PhoneOff from "lucide-react-native/icons/phone-off";
import { FOOTER_HEIGHT, useIsCompactFormFactor } from "@/constants/layout";
import { useVoice, useVoiceTelemetry } from "@/contexts/voice-context";
import { RealtimeVoiceMicrophoneButton } from "./realtime-voice-microphone-button";
import { VoiceBlackScreen } from "./voice-black-screen";
import { useVoiceListenLabels } from "./voice-listen-state";
import { VolumeMeter } from "./volume-meter";

/** `onStop` ends live voice only; `agentStop` is the agent's own Stop, shown while it runs. */
interface RealtimeVoiceOverlayProps {
  agentStop?: ReactNode;
  isMuted: boolean;
  isSwitching: boolean;
  onToggleMute: () => void;
  onStop: () => void;
}

const OVERLAY_BUTTON_SIZE = 44;
const OVERLAY_VERTICAL_PADDING = (FOOTER_HEIGHT - OVERLAY_BUTTON_SIZE) / 2;

/** One line beside the meter: his words while he talks, else how to send, else the mic state. */
function VoiceBarWords({
  liveText,
  waitingForOver,
  listenLabel,
}: {
  liveText: string;
  waitingForOver: boolean;
  listenLabel: string | undefined;
}) {
  const { t } = useTranslation();
  if (liveText) {
    return (
      // The newest words matter: a long turn is cut at its start, not its end.
      <Text
        style={styles.liveText}
        numberOfLines={1}
        ellipsizeMode="head"
        testID="realtime-voice-live-text"
      >
        {liveText}
      </Text>
    );
  }
  if (waitingForOver) {
    // Words wait for "over": without it they never reach the agent.
    return (
      <Text style={styles.listenLabel} numberOfLines={1} testID="realtime-voice-say-over">
        {t("realtimeVoice.sayOverToSend")}
      </Text>
    );
  }
  if (!listenLabel) return null;
  return (
    <Text style={styles.listenLabel} numberOfLines={1}>
      {listenLabel}
    </Text>
  );
}

export function RealtimeVoiceOverlay({
  agentStop,
  isMuted,
  isSwitching,
  onToggleMute,
  onStop,
}: RealtimeVoiceOverlayProps) {
  const { theme } = useUnistyles();
  const isCompact = useIsCompactFormFactor();
  const { t } = useTranslation();
  const { volume, isSpeaking } = useVoiceTelemetry();
  const { listenState, liveText, waitingForOver, wake, phase } = useVoice();
  const listen = useVoiceListenLabels(listenState);
  const isAsleep = listen?.asleep === true;
  // A tap wakes a sleeping mic, and cuts the agent's voice while it speaks.
  const canTapWake = isAsleep || phase === "playing";
  const handleTapWake = useCallback(() => wake("tap"), [wake]);
  const muteButtonStyle = useMemo(
    () => [
      styles.actionButton,
      styles.muteButton,
      isMuted ? styles.muteButtonMuted : undefined,
      isSwitching ? styles.buttonDisabled : undefined,
    ],
    [isMuted, isSwitching],
  );
  const endVoiceButtonStyle = useMemo(
    () => [
      styles.actionButton,
      styles.neutralButton,
      isSwitching ? styles.buttonDisabled : undefined,
    ],
    [isSwitching],
  );
  const blackButtonStyle = useMemo(() => [styles.actionButton, styles.neutralButton], []);
  // Lives in the panel, so ending live voice unmounts the panel and the black screen with it.
  const [isBlack, setIsBlack] = useState(false);
  const handleBlack = useCallback(() => setIsBlack(true), []);
  // Waking the screen is a wake: it opens a sleeping mic or cuts the agent's voice.
  const handleWake = useCallback(() => {
    setIsBlack(false);
    if (canTapWake) wake("tap");
  }, [canTapWake, wake]);
  return (
    // A phone-width bar has no room for the buttons beside the meter: the meter and the words
    // get a row of their own, and every button is a round icon button in the row under it.
    <View style={isCompact ? styles.containerCompact : styles.container}>
      {isBlack ? <VoiceBlackScreen onWake={handleWake} label={listen?.long} /> : null}
      <Pressable
        style={isCompact ? styles.meterContainerCompact : styles.meterContainer}
        onPress={handleTapWake}
        disabled={!canTapWake}
        accessibilityRole={canTapWake ? "button" : undefined}
        accessibilityLabel={listen?.long}
        testID="realtime-voice-listen-state"
      >
        {isAsleep ? null : (
          <VolumeMeter
            volume={volume}
            isMuted={isMuted}
            isSpeaking={isSpeaking}
            orientation="horizontal"
            variant={isCompact ? "compact" : "default"}
          />
        )}
        <VoiceBarWords
          liveText={liveText}
          waitingForOver={waitingForOver}
          listenLabel={listen?.short}
        />
      </Pressable>

      <View style={isCompact ? styles.actionsContainerCompact : styles.actionsContainer}>
        <RealtimeVoiceMicrophoneButton />

        {isCompact ? (
          <Pressable
            testID="realtime-voice-black"
            onPress={handleBlack}
            accessibilityRole="button"
            accessibilityLabel={t("realtimeVoice.actions.black")}
            style={blackButtonStyle}
          >
            <Moon size={theme.iconSize.lg} color={theme.colors.foreground} strokeWidth={2.5} />
          </Pressable>
        ) : (
          <Button
            testID="realtime-voice-black"
            leftIcon={Moon}
            onPress={handleBlack}
            accessibilityLabel={t("realtimeVoice.actions.black")}
          >
            {t("realtimeVoice.blackScreen.button")}
          </Button>
        )}

        <Pressable
          onPress={onToggleMute}
          disabled={isSwitching}
          accessibilityRole="button"
          accessibilityLabel={
            isMuted ? t("realtimeVoice.actions.unmute") : t("realtimeVoice.actions.mute")
          }
          style={muteButtonStyle}
        >
          {isMuted ? (
            <MicOff size={theme.iconSize.lg} color={theme.colors.palette.white} strokeWidth={2.5} />
          ) : (
            <Mic size={theme.iconSize.lg} color={theme.colors.foreground} strokeWidth={2.5} />
          )}
        </Pressable>

        <Pressable
          onPress={onStop}
          disabled={isSwitching}
          accessibilityRole="button"
          accessibilityLabel={t("realtimeVoice.actions.endVoice")}
          testID="realtime-voice-end"
          style={endVoiceButtonStyle}
        >
          {isSwitching ? (
            <LoadingSpinner size="small" color={theme.colors.foreground} />
          ) : (
            <PhoneOff size={theme.iconSize.lg} color={theme.colors.foreground} strokeWidth={2.5} />
          )}
        </Pressable>
        {agentStop}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    height: FOOTER_HEIGHT,
    borderRadius: theme.borderRadius["2xl"],
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: OVERLAY_VERTICAL_PADDING,
    backgroundColor: theme.colors.surface1,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  containerCompact: {
    flexDirection: "column",
    alignItems: "stretch",
    width: "100%",
    minHeight: FOOTER_HEIGHT,
    borderRadius: theme.borderRadius["2xl"],
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  meterContainer: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[1],
  },
  meterContainerCompact: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
    minHeight: theme.spacing[6],
    paddingHorizontal: theme.spacing[2],
  },
  listenLabel: {
    flexShrink: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  liveText: {
    flexShrink: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  actionsContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  actionsContainerCompact: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-evenly",
  },
  actionButton: {
    width: OVERLAY_BUTTON_SIZE,
    height: OVERLAY_BUTTON_SIZE,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  muteButton: {
    backgroundColor: theme.colors.surface0,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  muteButtonMuted: {
    backgroundColor: theme.colors.palette.red[600],
    borderColor: theme.colors.palette.red[800],
  },
  neutralButton: {
    backgroundColor: theme.colors.surface0,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
}));
