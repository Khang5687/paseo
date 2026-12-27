import { getFileNameFromPath } from "@/attachments/utils";
import { i18n } from "@/i18n/i18next";
import { getHostRuntimeStore, isHostRuntimeConnected } from "@/runtime/host-runtime";
import { withTransferProgress } from "@/stores/download-store";
import { addSavedFile } from "./saver";
import { getOfflineFile, type OfflineFile } from "./store";

/**
 * Copies a host file to this device for an app that is about to open it. The copy ages out of
 * Saved like any opened file. With the host away, the copy that is already here does.
 */
export async function fetchDeviceCopy(serverId: string, path: string): Promise<OfflineFile> {
  if (!isHostRuntimeConnected(getHostRuntimeStore().getSnapshot(serverId))) {
    const saved = await getOfflineFile(serverId, path);
    if (saved) return saved;
  }
  const result = await withTransferProgress(
    { serverId, scopeId: serverId, fileName: getFileNameFromPath(path) ?? path },
    (onProgress) => addSavedFile({ serverId, path, pinned: false, onProgress }),
  );
  if (result.status === "tooLarge") {
    throw new Error(i18n.t("offlineFiles.tooLarge", { size: result.maxFileMb }));
  }
  if (result.status === "failed") throw new Error(result.error);
  return result.file;
}
