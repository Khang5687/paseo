import { File as FSFile } from "expo-file-system";
import { startActivityAsync } from "expo-intent-launcher";
import { getFileNameFromPath } from "@/attachments/utils";
import { i18n } from "@/i18n/i18next";
import type { OfflineFile } from "@/offline-files/store";
import { paseoFiles } from "../../modules/paseo-files";
import type { OpenWithFile } from "./open-with";
import { ANY_TYPE, openWithType } from "./open-with-type";
import { copySavedFile } from "./saved-content";

// android.content.Intent: the other app may read the file. Not FLAG_ACTIVITY_NEW_TASK: Android
// answers such a start at once, and expo-intent-launcher can miss an answer that comes before it
// has stored its promise. The call then never ends, and every later one is refused.
const FLAG_GRANT_READ_URI_PERMISSION = 1;

export const canOpenWith: boolean = true;

/**
 * Shows Android's list of apps for the file. When no app claims the type, the list has every app
 * that opens files.
 */
export async function openWith({ uri, mimeType }: OpenWithFile): Promise<void> {
  const type = openWithType(mimeType, new FSFile(uri).type || null);
  if (await view(uri, type)) return;
  if (type !== ANY_TYPE && (await view(uri, ANY_TYPE))) return;
  throw new Error(i18n.t("downloads.noAppOpens"));
}

/**
 * False when Android has no app for the type. A binary without the module sends a plain view, which
 * goes straight to the app the owner once answered "Always" for.
 */
async function view(uri: string, type: string): Promise<boolean> {
  if (paseoFiles) return paseoFiles.chooseApp(uri, type);
  try {
    await startActivityAsync("android.intent.action.VIEW", {
      data: uri,
      type,
      flags: FLAG_GRANT_READ_URI_PERMISSION,
    });
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes("No Activity found")) return false;
    throw error;
  }
}

/** Opens a Saved copy. The other app gets a copy under the file's own name; Saved keeps an id. */
export async function openSavedFileWith(file: OfflineFile): Promise<void> {
  const copy = await copySavedFile(file, getFileNameFromPath(file.path) ?? file.path);
  await openWith({ uri: copy.contentUri, mimeType: file.mimeType });
}
