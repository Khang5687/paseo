import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { CaptureSettings } from "@getpaseo/expo-two-way-audio";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Switch } from "@/components/ui/switch";
import { usePhoneCaptureSettings } from "@/voice/use-phone-capture-settings";

/**
 * How this phone's voice capture is set up. Stored on the phone, not the host, so it reads the
 * same under every host; hidden where the platform owns capture (iOS, web, desktop).
 */
export function PhoneCaptureSettingsSection() {
  const control = usePhoneCaptureSettings();
  if (!control) return null;
  return <PhoneCaptureSection settings={control.settings} onChange={control.change} />;
}

export function PhoneCaptureSection({
  settings,
  onChange,
}: {
  settings: CaptureSettings;
  onChange: (patch: Partial<CaptureSettings>) => void;
}) {
  const { t } = useTranslation();
  const setNoiseFilter = useCallback(
    (noiseFilter: boolean) => onChange({ noiseFilter }),
    [onChange],
  );
  const setCallMic = useCallback((callMic: boolean) => onChange({ callMic }), [onChange]);
  return (
    <SettingsSection title={t("settings.voice.phone.title")} testID="voice-phone">
      <SettingsCard>
        <SettingsRow
          label={t("settings.voice.phone.noiseFilter")}
          hint={t("settings.voice.phone.noiseFilterHint")}
          testID="voice-phone-noise-filter"
        >
          <Switch
            value={settings.noiseFilter}
            onValueChange={setNoiseFilter}
            accessibilityLabel={t("settings.voice.phone.noiseFilter")}
          />
        </SettingsRow>
        <SettingsRow
          label={t("settings.voice.phone.callMic")}
          hint={t("settings.voice.phone.callMicHint")}
          testID="voice-phone-call-mic"
        >
          <Switch
            value={settings.callMic}
            onValueChange={setCallMic}
            accessibilityLabel={t("settings.voice.phone.callMic")}
          />
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
