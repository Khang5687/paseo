import type { ComponentType } from "react";
import type { NativeSyntheticEvent, ViewProps } from "react-native";

// Android only; index.android.ts has the real module.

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
  /**
   * Copies a file of this app into a folder from Android's picker (its tree URI) and answers the
   * file's `content://` address. It is called `<name>.part` until it is whole, so an app that is
   * killed halfway leaves no cut file under the real name. Rejects like `saveToDownloads`.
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
