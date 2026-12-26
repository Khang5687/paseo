import { useTranslation } from "react-i18next";
import { getFileNameFromPath } from "@/attachments/utils";
import { useStableEvent } from "@/hooks/use-stable-event";
import { withTransferProgress } from "@/stores/download-store";
import { addSavedFile } from "./saver";
import type { OfflineFile } from "./store";

/**
 * Gets this device's copy of a host file, for an app that is about to open it: `entry` when the
 * page already shows one, else a fresh one from the host. The copy ages out of Saved like any
 * opened file.
 */
export function useDeviceCopy(input: {
  serverId: string;
  path: string;
  entry: OfflineFile | null;
}): () => Promise<OfflineFile> {
  const { t } = useTranslation();
  return useStableEvent(async () => {
    const { serverId, path, entry } = input;
    if (entry) return entry;
    const result = await withTransferProgress(
      { serverId, scopeId: serverId, fileName: getFileNameFromPath(path) ?? path },
      (onProgress) => addSavedFile({ serverId, path, pinned: false, onProgress }),
    );
    if (result.status === "tooLarge") {
      throw new Error(t("offlineFiles.tooLarge", { size: result.maxFileMb }));
    }
    if (result.status === "failed") throw new Error(result.error);
    return result.file;
  });
}
