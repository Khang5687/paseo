import { getFileNameFromPath } from "@/attachments/utils";
import type { OfflineFile } from "@/offline-files/store";
import { copySavedFile } from "./saved-content";
import { shareFileUri } from "./share-file";

/** Phones: the share sheet, on a copy of a Saved file under the file's own name. */
export async function shareSavedFile(file: OfflineFile): Promise<void> {
  const fileName = getFileNameFromPath(file.path) ?? file.path;
  await shareFileUri((await copySavedFile(file, fileName)).uri, file.mimeType, fileName);
}
