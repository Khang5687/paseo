import type { OpenWithFile } from "./open-with";

/**
 * Android: why a file did not go to the folder the owner picked. "gone": deleted, or Paseo may no
 * longer write there. "silent": it did not answer; it stays picked.
 */
export type FolderProblem = "gone" | "silent";

/** How the owner wants downloads delivered; read from settings when a download starts. */
export interface SavePreferences {
  /** Ask where each file goes (the setting is on by default). Off saves to the device's default place. */
  askWhere: boolean;
  /** Android: the folder picked for "off" (a SAF tree URI); `null` is Downloads/Paseo. */
  folderUri: string | null;
  /** Android: remember the folder picked on the first save with "off". */
  onFolderPicked?: (folderUri: string) => void;
  /** Android: the picked folder is no longer there; the file went to Downloads/Paseo. */
  onFolderGone?: () => void;
}

/**
 * The downloaded file. A small file may be bytes. The HTTP route hands over a Blob on web and a
 * file already in the app cache on native, and a file read over the session socket arrives as a
 * Saved copy: a cache copy on native, a Blob in a browser, a path in managed storage on desktop.
 * So a big file never passes through JS memory. A platform rejects the kind it never produces.
 */
export type DownloadContent = Uint8Array | Blob | { uri: string } | { managedPath: string };

export interface SaveRequest {
  content: DownloadContent;
  fileName: string;
  mimeType: string | null;
  /** The file's size as the sender gave it, checked before the file goes on; `null` when unknown. */
  byteLength: number | null;
  preferences: SavePreferences;
}

export type SaveOutcome =
  /** The file is in a folder. `where` names it for the toast; `revealPath` lets desktop show it. */
  | {
      kind: "saved";
      where: string;
      revealPath: string | null;
      /** Android: the saved file itself, for another app to open. */
      openWith?: OpenWithFile;
      /** The file went to the default place, and why. */
      folderProblem?: FolderProblem;
    }
  /** The share sheet or the browser took over; Paseo cannot tell where the file went. */
  | { kind: "handedOff" }
  | { kind: "cancelled" };
