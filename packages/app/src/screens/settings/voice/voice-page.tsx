import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { StyleSheet } from "react-native-unistyles";
import type { SpeechSettingsPatch } from "@getpaseo/protocol/speech/rpc-schemas";
import {
  SettingsCard,
  SettingsDetailRow,
  SettingsRow,
  SettingsSection,
} from "@/components/settings";
import { Alert } from "@/components/ui/alert";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/contexts/toast-api-context";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { PhoneCaptureSettingsSection } from "./phone-capture-section";
import { SpeechProviderSheet } from "./speech-provider-sheet";
import { useLocalSpeechModels } from "./use-local-speech-models";
import { useWakeWordSupported } from "@/voice/wake-word/use-wake-word-supported";
import {
  getSpeechSite,
  summarizeSpeechSite,
  type SpeechSiteId,
  type SpeechSiteSummary,
} from "./voice-settings";

type SavePatch = (patch: SpeechSettingsPatch) => Promise<unknown>;
type VoiceSendMode = "auto" | "over";
type VoiceListenMode = "always" | "wake";
// Reply window steps in seconds; any other number in config.json shows as its own option.
const REPLY_WINDOW_SECONDS = [0, 5, 8, 15];
const DEFAULT_REPLY_WINDOW_SECONDS = 8;
// Read-back speed steps; any other number in config.json shows as its own "<n>x" option.
const SPEECH_SPEEDS = [1, 1.2, 1.4];
const EMPTY_ENV_OVERRIDES: Record<string, string> = {};
// Provisional pair (Q226); any "<provider>/<model>" in config.json works and shows as Custom.
const SIDE_HELPER_MODELS = [
  {
    value: "omp/anthropic/claude-haiku-5-5",
    label: "Haiku 5.5",
    testID: "voice-side-helper-haiku",
  },
  {
    value: "omp/anthropic/claude-sonnet-5-5",
    label: "Sonnet 5.5",
    testID: "voice-side-helper-sonnet",
  },
];

// The sheet mounts fresh for every open (docs/forms.md); `openCount` keys each mount.
interface OpenSheet {
  siteId: SpeechSiteId;
  visible: boolean;
  openCount: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Its own component so the page stays under the complexity limit; hidden on hosts without alerts.
function NoTextWarningRow(props: {
  serverId: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const supported = useHostFeature(props.serverId, "voiceAlerts");
  if (!supported) return null;
  return (
    <FeatureSwitchRow
      label={t("settings.voice.voiceMode.noTextWarning")}
      hint={t("settings.voice.voiceMode.noTextWarningHint")}
      envVar={undefined}
      value={props.value}
      onChange={props.onChange}
      testID="voice-no-text-warning"
    />
  );
}

export function HostVoicePage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "speechSettings");
  const sendModeSupported = useHostFeature(serverId, "voiceSendMode");
  const sideHelperSupported = useHostFeature(serverId, "voiceSideHelper");
  const speechSpeedSupported = useHostFeature(serverId, "voiceSpeechSpeed");
  const elevenLabsTtsSupported = useHostFeature(serverId, "voiceElevenLabs");
  const elevenLabsSttSupported = useHostFeature(serverId, "voiceElevenLabsStt");
  const mistralSttSupported = useHostFeature(serverId, "voiceMistralStt");
  const mistralTtsSupported = useHostFeature(serverId, "voiceMistralTts");
  const followVoiceSupported = useHostFeature(serverId, "dictationSttFollowsVoice");
  const providerSupport = useMemo(
    () => ({
      tts: elevenLabsTtsSupported,
      stt: elevenLabsSttSupported,
      mistralStt: mistralSttSupported,
      mistralTts: mistralTtsSupported,
      followVoice: followVoiceSupported,
    }),
    [
      elevenLabsSttSupported,
      elevenLabsTtsSupported,
      followVoiceSupported,
      mistralSttSupported,
      mistralTtsSupported,
    ],
  );
  const sendBeepSupported = useHostFeature(serverId, "voiceSendBeep");
  const thinkingSoundSupported = useHostFeature(serverId, "voiceThinkingSound");
  const smartEndSupported = useHostFeature(serverId, "voiceSmartEnd");
  const micFlowSupported = useHostFeature(serverId, "voiceMicFlow");
  const { config, patchConfig } = useDaemonConfig(serverId);
  const localModels = useLocalSpeechModels(serverId);
  const { refresh: refreshModels } = localModels;
  const [sheet, setSheet] = useState<OpenSheet | null>(null);

  // Selecting a model changes which models are in use, so the catalog is re-read after a save.
  const save = useCallback<SavePatch>(
    async (patch) => {
      await patchConfig({ features: patch });
      refreshModels();
    },
    [patchConfig, refreshModels],
  );
  const saveSwitch = useCallback(
    (patch: SpeechSettingsPatch) => {
      save(patch).catch((error: unknown) => {
        toast.error(`${t("settings.voice.saveError")}: ${errorMessage(error)}`);
      });
    },
    [save, t, toast],
  );
  const setDictationEnabled = useCallback(
    (enabled: boolean) => saveSwitch({ dictation: { enabled } }),
    [saveSwitch],
  );
  const setVoiceModeEnabled = useCallback(
    (enabled: boolean) => saveSwitch({ voiceMode: { enabled } }),
    [saveSwitch],
  );
  const setSendMode = useCallback(
    (sendMode: VoiceSendMode) => saveSwitch({ voiceMode: { sendMode } }),
    [saveSwitch],
  );
  const setListenMode = useCallback(
    (listenMode: VoiceListenMode) => saveSwitch({ voiceMode: { listenMode } }),
    [saveSwitch],
  );
  const setReplyWindowSeconds = useCallback(
    (replyWindowSeconds: number) => saveSwitch({ voiceMode: { replyWindowSeconds } }),
    [saveSwitch],
  );
  const setSendBeep = useCallback(
    (sendBeep: boolean) => saveSwitch({ voiceMode: { sendBeep } }),
    [saveSwitch],
  );
  const setNoTextWarning = useCallback(
    (noTextWarning: boolean) => saveSwitch({ voiceMode: { noTextWarning } }),
    [saveSwitch],
  );
  const setThinkingSound = useCallback(
    (thinkingSound: boolean) => saveSwitch({ voiceMode: { thinkingSound } }),
    [saveSwitch],
  );
  const setSmartEnd = useCallback(
    (smartEnd: boolean) => saveSwitch({ voiceMode: { smartEnd } }),
    [saveSwitch],
  );
  const setTraceAudio = useCallback(
    (traceAudio: boolean) => saveSwitch({ voiceMode: { traceAudio } }),
    [saveSwitch],
  );
  const setWakeWord = useCallback(
    (wakeWord: boolean) => saveSwitch({ voiceMode: { wakeWord } }),
    [saveSwitch],
  );
  const setSpeechSpeed = useCallback(
    (speechSpeed: number) => saveSwitch({ voiceMode: { speechSpeed } }),
    [saveSwitch],
  );
  const setSideHelperModel = useCallback(
    (sideHelperModel: string) => saveSwitch({ voiceMode: { sideHelperModel } }),
    [saveSwitch],
  );
  const setCleanupEnabled = useCallback(
    (enabled: boolean) => saveSwitch({ voiceMode: { cleanup: { enabled } } }),
    [saveSwitch],
  );
  const openSheet = useCallback((siteId: SpeechSiteId) => {
    setSheet((current) => ({
      siteId,
      visible: true,
      openCount: (current?.openCount ?? 0) + 1,
    }));
  }, []);
  const closeSheet = useCallback(() => {
    setSheet((current) => (current ? { ...current, visible: false } : null));
  }, []);
  const dismissSheet = useCallback(() => setSheet(null), []);

  if (!isConnected) {
    return <Alert size="md" variant="warning" title={t("settings.voice.offline")} />;
  }
  if (!supported) {
    return <Alert size="md" variant="warning" title={t("settings.voice.updateHost")} />;
  }
  const features = config?.features;
  if (!features) {
    return (
      <View style={styles.loading}>
        <LoadingSpinner size="large" color={styles.spinnerColor.color} />
      </View>
    );
  }
  const envOverrides = config?.envOverrides ?? EMPTY_ENV_OVERRIDES;
  const siteRow = (siteId: SpeechSiteId, label: string) => (
    <SpeechSiteRow
      siteId={siteId}
      label={label}
      summary={summarizeSpeechSite({
        siteId,
        site: getSpeechSite(features, siteId),
        envOverrides,
        localModels: localModels.models,
      })}
      onOpen={openSheet}
    />
  );
  const sheetSite = sheet ? getSpeechSite(features, sheet.siteId) : null;

  return (
    <View testID="voice-settings">
      <SettingsSection title={t("settings.voice.dictation.title")} testID="voice-dictation">
        <SettingsCard>
          <FeatureSwitchRow
            label={t("settings.voice.dictation.enabled")}
            hint={t("settings.voice.dictation.enabledHint")}
            envVar={envOverrides["features.dictation.enabled"]}
            value={features.dictation.enabled}
            onChange={setDictationEnabled}
          />
          {siteRow("dictation.stt", t("settings.voice.sites.dictationStt"))}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection
        title={t("settings.voice.voiceMode.title")}
        info={t("settings.voice.voiceMode.info")}
        testID="voice-voice-mode"
      >
        <SettingsCard>
          <FeatureSwitchRow
            label={t("settings.voice.voiceMode.enabled")}
            hint={t("settings.voice.voiceMode.enabledHint")}
            envVar={envOverrides["features.voiceMode.enabled"]}
            value={features.voiceMode.enabled}
            onChange={setVoiceModeEnabled}
          />
          {sendModeSupported ? (
            <SendModeRow
              value={features.voiceMode.sendMode === "over" ? "over" : "auto"}
              onChange={setSendMode}
            />
          ) : null}
          {sendBeepSupported ? (
            <FeatureSwitchRow
              label={t("settings.voice.voiceMode.sendBeep")}
              hint={t("settings.voice.voiceMode.sendBeepHint")}
              envVar={undefined}
              value={features.voiceMode.sendBeep !== false}
              onChange={setSendBeep}
              testID="voice-send-beep"
            />
          ) : null}
          <NoTextWarningRow
            serverId={serverId}
            value={features.voiceMode.noTextWarning !== false}
            onChange={setNoTextWarning}
          />
          {thinkingSoundSupported ? (
            <FeatureSwitchRow
              label={t("settings.voice.voiceMode.thinkingSound")}
              hint={t("settings.voice.voiceMode.thinkingSoundHint")}
              envVar={undefined}
              value={features.voiceMode.thinkingSound === true}
              onChange={setThinkingSound}
              testID="voice-thinking-sound"
            />
          ) : null}
          {smartEndSupported ? (
            <FeatureSwitchRow
              label={t("settings.voice.voiceMode.smartEnd")}
              hint={t("settings.voice.voiceMode.smartEndHint")}
              envVar={undefined}
              value={features.voiceMode.smartEnd === true}
              onChange={setSmartEnd}
              testID="voice-smart-end"
            />
          ) : null}
          <TraceAudioRow
            serverId={serverId}
            value={features.voiceMode.traceAudio !== false}
            onChange={setTraceAudio}
          />
          {micFlowRows(micFlowSupported, features.voiceMode, {
            setListenMode,
            setReplyWindowSeconds,
          })}
          <WakeWordRow
            serverId={serverId}
            value={features.voiceMode.wakeWord !== false}
            onChange={setWakeWord}
          />
          {speechSpeedSupported && features.voiceMode.speechSpeed !== undefined ? (
            <SpeechSpeedRow value={features.voiceMode.speechSpeed} onChange={setSpeechSpeed} />
          ) : null}
          {sideHelperSupported && features.voiceMode.sideHelperModel ? (
            <SideHelperModelRow
              value={features.voiceMode.sideHelperModel}
              onChange={setSideHelperModel}
            />
          ) : null}
          <CleanupRow
            serverId={serverId}
            cleanup={features.voiceMode.cleanup}
            onChange={setCleanupEnabled}
          />
          {siteRow("voiceMode.stt", t("settings.voice.sites.voiceModeStt"))}
          {siteRow("voiceMode.tts", t("settings.voice.sites.voiceModeTts"))}
        </SettingsCard>
      </SettingsSection>
      <PhoneCaptureSettingsSection />
      {sheet && sheetSite && sheetSite.provider !== "unknown" ? (
        <SpeechProviderSheet
          key={sheet.openCount}
          title={siteLabel(t, sheet.siteId)}
          siteId={sheet.siteId}
          site={sheetSite}
          envOverrides={envOverrides}
          providerSupport={providerSupport}
          localModels={localModels}
          visible={sheet.visible}
          onClose={closeSheet}
          onDismiss={dismissSheet}
          save={save}
        />
      ) : null}
    </View>
  );
}

function siteLabel(t: TFunction, siteId: SpeechSiteId): string {
  switch (siteId) {
    case "dictation.stt":
      return t("settings.voice.sites.dictationStt");
    case "voiceMode.stt":
      return t("settings.voice.sites.voiceModeStt");
    case "voiceMode.tts":
      return t("settings.voice.sites.voiceModeTts");
  }
}

/** Hidden unless the host stores the switch and this device can run the detector. */
function WakeWordRow({
  serverId,
  value,
  onChange,
}: {
  serverId: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const supported = useWakeWordSupported(serverId);
  if (!supported) return null;
  return (
    <FeatureSwitchRow
      label={t("settings.voice.voiceMode.wakeWord")}
      hint={t("settings.voice.voiceMode.wakeWordHint")}
      envVar={undefined}
      value={value}
      onChange={onChange}
      testID="voice-wake-word"
    />
  );
}

/**
 * "Clean up my words": voice mode and the message box mic. Hidden on hosts that predate it; the
 * hint says when the host has no Mistral key, since the words then go as heard.
 */
function CleanupRow({
  serverId,
  cleanup,
  onChange,
}: {
  serverId: string;
  cleanup: { enabled: boolean; hasApiKey: boolean } | undefined;
  onChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const supported = useHostFeature(serverId, "voiceCleanup");
  if (!supported || !cleanup) return null;
  return (
    <FeatureSwitchRow
      label={t("settings.voice.voiceMode.cleanup")}
      hint={
        cleanup.hasApiKey
          ? t("settings.voice.voiceMode.cleanupHint")
          : t("settings.voice.voiceMode.cleanupNoKeyHint")
      }
      envVar={undefined}
      value={cleanup.enabled}
      onChange={onChange}
      testID="voice-cleanup"
    />
  );
}

/** Hidden until the host keeps turn audio for the voice trace. */
function TraceAudioRow({
  serverId,
  value,
  onChange,
}: {
  serverId: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const supported = useHostFeature(serverId, "voiceTraceAudio");
  if (!supported) return null;
  return (
    <FeatureSwitchRow
      label={t("settings.voice.voiceMode.traceAudio")}
      hint={t("settings.voice.voiceMode.traceAudioHint")}
      envVar={undefined}
      value={value}
      onChange={onChange}
      testID="voice-trace-audio"
    />
  );
}

function SendModeRow({
  value,
  onChange,
}: {
  value: VoiceSendMode;
  onChange: (value: VoiceSendMode) => void;
}) {
  const { t } = useTranslation();
  return (
    <SettingsRow
      label={t("settings.voice.voiceMode.sendMode")}
      hint={
        value === "over"
          ? t("settings.voice.voiceMode.sendModeOverHint")
          : t("settings.voice.voiceMode.sendModeAutoHint")
      }
      testID="voice-send-mode"
    >
      <SegmentedControl<VoiceSendMode>
        value={value}
        onValueChange={onChange}
        options={[
          {
            value: "auto",
            label: t("settings.voice.voiceMode.sendModeAuto"),
            testID: "voice-send-mode-auto",
          },
          {
            value: "over",
            label: t("settings.voice.voiceMode.sendModeOver"),
            testID: "voice-send-mode-over",
          },
        ]}
      />
    </SettingsRow>
  );
}

/**
 * The Mic row, and Listen after reply under it in wake mode, on a host that has the mic flow.
 * An array, not a fragment, so the card draws a divider between the two rows.
 */
function micFlowRows(
  supported: boolean,
  voiceMode: { listenMode?: string; replyWindowSeconds?: number },
  actions: {
    setListenMode: (value: VoiceListenMode) => void;
    setReplyWindowSeconds: (value: number) => void;
  },
) {
  if (!supported) return null;
  const listenMode = voiceMode.listenMode === "wake" ? "wake" : "always";
  const rows = [
    <ListenModeRow key="listen-mode" value={listenMode} onChange={actions.setListenMode} />,
  ];
  if (listenMode === "wake") {
    rows.push(
      <ReplyWindowRow
        key="reply-window"
        value={voiceMode.replyWindowSeconds ?? DEFAULT_REPLY_WINDOW_SECONDS}
        onChange={actions.setReplyWindowSeconds}
      />,
    );
  }
  return rows;
}

function ListenModeRow({
  value,
  onChange,
}: {
  value: VoiceListenMode;
  onChange: (value: VoiceListenMode) => void;
}) {
  const { t } = useTranslation();
  return (
    <SettingsRow
      label={t("settings.voice.voiceMode.listenMode")}
      hint={
        value === "wake"
          ? t("settings.voice.voiceMode.listenModeWakeHint")
          : t("settings.voice.voiceMode.listenModeAlwaysHint")
      }
      testID="voice-listen-mode"
    >
      <SegmentedControl<VoiceListenMode>
        value={value}
        onValueChange={onChange}
        options={[
          {
            value: "always",
            label: t("settings.voice.voiceMode.listenModeAlways"),
            testID: "voice-listen-mode-always",
          },
          {
            value: "wake",
            label: t("settings.voice.voiceMode.listenModeWake"),
            testID: "voice-listen-mode-wake",
          },
        ]}
      />
    </SettingsRow>
  );
}

function ReplyWindowRow({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const { t } = useTranslation();
  const steps = REPLY_WINDOW_SECONDS.includes(value)
    ? REPLY_WINDOW_SECONDS
    : [...REPLY_WINDOW_SECONDS, value];
  const handleChange = useCallback((next: string) => onChange(Number(next)), [onChange]);
  return (
    <SettingsRow
      label={t("settings.voice.voiceMode.replyWindow")}
      hint={t("settings.voice.voiceMode.replyWindowHint")}
      testID="voice-reply-window"
    >
      <SegmentedControl<string>
        value={String(value)}
        onValueChange={handleChange}
        options={steps.map((seconds) => ({
          value: String(seconds),
          label:
            seconds === 0
              ? t("settings.voice.voiceMode.replyWindowOff")
              : t("settings.voice.voiceMode.replyWindowSeconds", { seconds }),
          testID: `voice-reply-window-${seconds}`,
        }))}
      />
    </SettingsRow>
  );
}

function SpeechSpeedRow({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const { t } = useTranslation();
  const speeds = SPEECH_SPEEDS.includes(value) ? SPEECH_SPEEDS : [...SPEECH_SPEEDS, value];
  const handleChange = useCallback((next: string) => onChange(Number(next)), [onChange]);
  return (
    <SettingsRow
      label={t("settings.voice.voiceMode.speechSpeed")}
      hint={t("settings.voice.voiceMode.speechSpeedHint")}
      testID="voice-speech-speed"
    >
      <SegmentedControl<string>
        value={String(value)}
        onValueChange={handleChange}
        options={speeds.map((speed) => ({
          value: String(speed),
          label: speed === 1 ? t("settings.voice.voiceMode.speechSpeedNormal") : `${speed}x`,
          testID: `voice-speech-speed-${speed}`,
        }))}
      />
    </SettingsRow>
  );
}

function SideHelperModelRow({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const known = SIDE_HELPER_MODELS.some((model) => model.value === value);
  const options = known
    ? SIDE_HELPER_MODELS
    : [
        ...SIDE_HELPER_MODELS,
        {
          value,
          label: t("settings.voice.voiceMode.sideHelperModelCustom"),
          testID: "voice-side-helper-custom",
        },
      ];
  return (
    <SettingsRow
      label={t("settings.voice.voiceMode.sideHelperModel")}
      hint={t("settings.voice.voiceMode.sideHelperModelHint")}
      testID="voice-side-helper-model"
    >
      <SegmentedControl<string> value={value} onValueChange={onChange} options={options} />
    </SettingsRow>
  );
}

function FeatureSwitchRow({
  label,
  hint,
  envVar,
  value,
  onChange,
  testID,
}: {
  label: string;
  hint: string;
  envVar: string | undefined;
  value: boolean;
  onChange: (value: boolean) => void;
  testID?: string;
}) {
  const { t } = useTranslation();
  return (
    <SettingsRow
      label={label}
      hint={envVar ? t("settings.voice.setBy", { name: envVar }) : hint}
      testID={testID}
    >
      <Switch
        value={value}
        onValueChange={onChange}
        disabled={Boolean(envVar)}
        accessibilityLabel={label}
      />
    </SettingsRow>
  );
}

function SpeechSiteRow({
  siteId,
  label,
  summary,
  onOpen,
}: {
  siteId: SpeechSiteId;
  label: string;
  summary: SpeechSiteSummary;
  onOpen: (siteId: SpeechSiteId) => void;
}) {
  const { t } = useTranslation();
  const open = useCallback(() => onOpen(siteId), [onOpen, siteId]);
  return (
    <SettingsDetailRow
      label={label}
      summary={summaryLabel(t, summary)}
      onPress={open}
      disabled={summary.kind === "unknown"}
      testID={`voice-site-${siteId}`}
    />
  );
}

function summaryLabel(t: TFunction, summary: SpeechSiteSummary): string {
  switch (summary.kind) {
    case "local":
      return summary.model
        ? `${t("settings.voice.providers.local")} · ${summary.model}`
        : t("settings.voice.providers.local");
    case "openai":
      return `${t("settings.voice.providers.openai")} · ${
        summary.missingKey ? t("settings.voice.openai.missingKey") : summary.model
      }`;
    case "elevenlabs":
      if (summary.missingKey) {
        return `${t("settings.voice.providers.elevenlabs")} · ${t("settings.voice.openai.missingKey")}`;
      }
      return summary.route === "openrouter"
        ? `${t("settings.voice.providers.elevenlabs")} · ${t("settings.voice.elevenlabs.route.openrouter")}`
        : t("settings.voice.providers.elevenlabs");
    case "mistral":
      return summary.missingKey
        ? `${t("settings.voice.providers.mistral")} · ${t("settings.voice.openai.missingKey")}`
        : t("settings.voice.providers.mistral");
    case "voice":
      return `${t("settings.voice.providers.voice")} · ${summaryLabel(t, summary.uses)}`;
    case "unknown":
      return t("settings.voice.unknownProvider", { provider: summary.provider });
  }
}

const styles = StyleSheet.create((theme) => ({
  loading: {
    paddingVertical: theme.spacing[8],
    alignItems: "center",
  },
  spinnerColor: {
    color: theme.colors.foregroundMuted,
  },
}));
