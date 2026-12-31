import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { getIsElectron, isWeb } from "@/constants/platform";
import { describeFolder, pickDirectory } from "@/downloads/folder";
import { canSaveToSystemDownloads, SYSTEM_DOWNLOADS_NAME } from "@/downloads/system-downloads";
import { useAppSettings } from "@/hooks/use-settings";

type SaveHintKey = "web" | "desktop" | "ios" | "android";

function saveHintKey(): SaveHintKey {
  if (getIsElectron()) return "desktop";
  if (isWeb) return "web";
  return Platform.OS === "ios" ? "ios" : "android";
}

/** Where Download puts a file: asked every time, or a fixed place. */
export function SaveLocationSection() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const hintKey = saveHintKey();
  const changeAsk = useCallback(
    (downloadAskWhere: boolean) => void updateSettings({ downloadAskWhere }),
    [updateSettings],
  );
  const chooseFolder = useCallback(async () => {
    const folder = await pickDirectory();
    if (folder) {
      await updateSettings({ downloadFolderUri: folder.uri });
    }
  }, [updateSettings]);
  const resetFolder = useCallback(
    () => void updateSettings({ downloadFolderUri: null }),
    [updateSettings],
  );
  const pickedFolder = describeFolder(settings.downloadFolderUri);
  const folderName = pickedFolder ?? (canSaveToSystemDownloads ? SYSTEM_DOWNLOADS_NAME : null);

  return (
    <SettingsSection title={t("settings.files.save.title")} testID="save-location-settings">
      <SettingsCard>
        <SettingsSwitch
          label={t("settings.files.save.askWhere")}
          hint={t(`settings.files.save.askWhereHint.${hintKey}`)}
          value={settings.downloadAskWhere}
          onValueChange={changeAsk}
          disabled={hintKey === "web"}
          testID="save-location-ask"
        />
        {hintKey === "android" && !settings.downloadAskWhere ? (
          <SettingsRow
            label={t("settings.files.save.folder")}
            hint={folderName ?? t("settings.files.save.folderNone")}
            testID="save-location-folder"
          >
            <Button variant="outline" size="sm" onPress={chooseFolder}>
              {folderName ? t("settings.files.save.change") : t("settings.files.save.choose")}
            </Button>
          </SettingsRow>
        ) : null}
        {hintKey === "android" &&
        canSaveToSystemDownloads &&
        !settings.downloadAskWhere &&
        settings.downloadFolderUri ? (
          <SettingsRow
            label={t("settings.files.save.backToDefault", { folder: SYSTEM_DOWNLOADS_NAME })}
            testID="save-location-default"
          >
            <Button variant="ghost" size="sm" onPress={resetFolder}>
              {t("settings.files.save.useDefault")}
            </Button>
          </SettingsRow>
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}
