import { File as FSFile } from "expo-file-system";
import { pathToFileUri } from "@/attachments/utils";
import type { OfflineFile } from "@/offline-files/store";
import { resolveDownloadTargetFile } from "./cache-file";
import type { DownloadContent } from "./types";

/**
 * A copy of a Saved file in the app cache, under the file's own name, for a folder or another
 * app. The copy runs in the native layer, so the file never passes through JS memory.
 */
export async function copySavedFile(file: OfflineFile, fileName: string): Promise<FSFile> {
  const target = resolveDownloadTargetFile(fileName);
  await new FSFile(pathToFileUri(file.attachment.storageKey)).copy(target);
  return target;
}

/** Phones. The save step moves the file it is given, and the Saved copy has to stay. */
export async function readSavedContent(
  file: OfflineFile,
  fileName: string,
): Promise<DownloadContent> {
  return { uri: (await copySavedFile(file, fileName)).uri };
}
