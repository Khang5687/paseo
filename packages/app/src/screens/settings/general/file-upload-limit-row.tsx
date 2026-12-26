import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { SettingsSelect } from "@/components/settings";
import { FILE_UPLOAD_LIMIT_CHOICES, formatFileUploadLimit } from "@/attachments/upload-limit";
import { useAppSettings } from "@/hooks/use-settings";

/** Settings > General: the largest file this device uploads to a host. */
export function FileUploadLimitRow() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const options = useMemo(
    () =>
      FILE_UPLOAD_LIMIT_CHOICES.map((bytes) => ({
        value: String(bytes),
        label: formatFileUploadLimit(bytes),
      })),
    [],
  );
  const change = useCallback(
    (value: string) => void updateSettings({ fileUploadLimitBytes: Number(value) }),
    [updateSettings],
  );
  return (
    <SettingsSelect
      label={t("settings.general.fileUploadLimit.label")}
      hint={t("settings.general.fileUploadLimit.description")}
      value={String(settings.fileUploadLimitBytes)}
      options={options}
      onValueChange={change}
      testID="settings-file-upload-limit"
    />
  );
}
