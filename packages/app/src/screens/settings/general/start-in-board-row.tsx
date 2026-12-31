import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { SettingsSwitch } from "@/components/settings";
import { useAppSettings } from "@/hooks/use-settings";

/** "Start in board mode" for this device (docs/control-board.md). */
export function StartInBoardRow() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const change = useCallback(
    (startInBoard: boolean) => void updateSettings({ startInBoard }),
    [updateSettings],
  );
  return (
    <SettingsSwitch
      label={t("settings.general.startInBoard.label")}
      hint={t("settings.general.startInBoard.description")}
      value={settings.startInBoard}
      onValueChange={change}
      testID="settings-start-in-board"
    />
  );
}
