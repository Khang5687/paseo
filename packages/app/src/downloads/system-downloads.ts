import type { File as FSFile } from "expo-file-system";
import { paseoFiles } from "../../modules/paseo-files";
import { androidTypeOf } from "./android-type";
import { systemDownloadsProblem } from "./problem";

/** Names the folder in the note and in Settings. Android's own apps call it "Downloads" too. */
export const SYSTEM_DOWNLOADS_NAME = "Downloads/Paseo";
const FOLDER = "Paseo";

/**
 * Whether a download can go to the phone's own Downloads folder with nothing asked. Android only,
 * and only in a binary that has the module; it is the default place there.
 */
export const canSaveToSystemDownloads: boolean = paseoFiles !== null;

/** Puts a copy of the file in Downloads/Paseo and answers its `content://` address. */
export function saveToSystemDownloads(file: FSFile, name: string): Promise<string> {
  if (!paseoFiles) {
    return Promise.reject(new Error("This device has no shared Downloads folder."));
  }
  return paseoFiles
    .saveToDownloads(file.uri, file.size, FOLDER, name, androidTypeOf(name))
    .catch((error: unknown) => {
      throw systemDownloadsProblem(error, SYSTEM_DOWNLOADS_NAME);
    });
}
