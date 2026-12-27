import type { ComponentType } from "react";
import type { NativeSyntheticEvent, ViewProps } from "react-native";

// Android only; index.android.ts has the real module.

/**
 * What became of a folder from Android's picker. "gone": it was deleted from the phone's storage,
 * or Paseo may no longer write there. "silent": nothing came back within ten seconds, or the place
 * is not on the phone and says it has no such folder, which is also what it says while offline.
 */
export type FolderState = "there" | "gone" | "silent";

/**
 * What Android can do with a file that expo-file-system and expo-intent-launcher cannot. Kotlin
 * in android/src/main/java/sh/paseo/files; docs/downloads.md says when each is used.
 */
export interface PaseoFilesModule {
  /**
   * Copies a file of this app to `Downloads/<folder>/<name>` and answers its `content://` address.
   * Android numbers a taken name. Rejects, and leaves nothing, unless all `size` bytes land.
   */
  saveToDownloads(
    fileUri: string,
    size: number,
    folder: string,
    name: string,
    mimeType: string,
  ): Promise<string>;
  /** Looks for a folder from Android's picker, by its tree URI. Never blocks the app. */
  findFolder(folderUri: string): Promise<FolderState>;
  /**
   * Copies a file of this app into a folder from Android's picker (its tree URI) and answers the
   * file's `content://` address. It is called `<name>.part` until it is whole, so an app that is
   * killed halfway leaves no cut file under the real name. Rejects like `saveToDownloads`, with the
   * code `ERR_FOLDER_NO_ANSWER` when the folder takes no new file. Saves into one folder wait for
   * each other; other folders go on.
   */
  saveToFolder(
    fileUri: string,
    size: number,
    folderUri: string,
    name: string,
    mimeType: string,
  ): Promise<string>;
  /** Lists the apps that open the file; false when there is none for the type. */
  chooseApp(contentUri: string, mimeType: string): Promise<boolean>;
}

export const paseoFiles: PaseoFilesModule | null = null;

export interface PdfViewProps extends ViewProps {
  uri: string;
  onPage: (event: NativeSyntheticEvent<{ page: number; count: number }>) => void;
  onFailed: (event: NativeSyntheticEvent<{ locked: boolean }>) => void;
}

export const PdfView: ComponentType<PdfViewProps> | null = null;
