import { getFileNameFromPath } from "@/attachments/utils";
import { readOfflineFileBytes, type OfflineFile } from "@/offline-files/store";
import { saveBrowserFile } from "./browser-download";

/** Web and Electron have no share sheet: the browser downloads the Saved file. */
export async function shareSavedFile(file: OfflineFile): Promise<void> {
  const bytes = new Uint8Array(await readOfflineFileBytes(file));
  saveBrowserFile(
    new Blob([bytes], { type: file.mimeType }),
    getFileNameFromPath(file.path) ?? file.path,
  );
}
