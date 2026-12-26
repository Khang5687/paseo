import type { ComponentType } from "react";
import type { NativeSyntheticEvent, ViewProps } from "react-native";

// Android only; index.android.ts has the real module.

export interface PaseoFilesModule {
  /** Copies a file of this app to `Downloads/<folder>/<name>`; Android numbers a taken name. */
  saveToDownloads(
    fileUri: string,
    folder: string,
    name: string,
    mimeType: string,
  ): Promise<{ uri: string; size: number }>;
  /** Lists the apps that open the file; false when there is none for the type. */
  chooseApp(contentUri: string, mimeType: string): Promise<boolean>;
}

export interface PdfViewProps extends ViewProps {
  uri: string;
  onPage: (event: NativeSyntheticEvent<{ page: number; count: number }>) => void;
  onFailed: (event: NativeSyntheticEvent<{ locked: boolean }>) => void;
}

export const paseoFiles: PaseoFilesModule | null = null;

export const PdfView: ComponentType<PdfViewProps> | null = null;
