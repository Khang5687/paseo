import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { SettingsSwitch } from "@/components/settings";
import { useAppSettings } from "@/hooks/use-settings";

/** "Record my taps" for this device (docs/usage-page.md). */
export function RecordTapsRow() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const change = useCallback(
    (recordTaps: boolean) => void updateSettings({ recordTaps }),
    [updateSettings],
  );
  return (
    <SettingsSwitch
      label={t("settings.general.recordTaps.label")}
      hint={t("settings.general.recordTaps.description")}
      value={settings.recordTaps}
      onValueChange={change}
      testID="settings-record-taps"
    />
  );
}
