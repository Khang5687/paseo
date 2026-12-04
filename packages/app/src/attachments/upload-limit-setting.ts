import { formatFileUploadLimit } from "@/attachments/upload-limit";
import { queryClient } from "@/data/query-client";
import { loadAppSettingsFromStorage } from "@/hooks/use-settings";
import { APP_SETTINGS_QUERY_KEY, type AppSettings } from "@/hooks/use-settings/storage";
import { i18n } from "@/i18n/i18next";

/** The upload limit chosen in Settings on this device. */
export async function getFileUploadLimitBytes(): Promise<number> {
  const cached = queryClient.getQueryData<AppSettings>(APP_SETTINGS_QUERY_KEY);
  return (cached ?? (await loadAppSettingsFromStorage())).fileUploadLimitBytes;
}

export function fileTooLargeMessage(fileName: string, limitBytes: number): string {
  return i18n.t("composer.errors.fileTooLarge", {
    size: formatFileUploadLimit(limitBytes),
    fileName,
  });
}
