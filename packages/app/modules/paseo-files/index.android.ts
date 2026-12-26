import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ComponentType } from "react";
import type { PaseoFilesModule, PdfViewProps } from "./index";

// What Android can do with a file that expo-file-system and expo-intent-launcher cannot: write
// into Downloads with no folder picker, always list the apps that open a file, and draw a PDF.
// Kotlin in android/src/main/java/sh/paseo/files; docs/downloads.md says when each is used.

/** Null on an Android binary built before the module. */
export const paseoFiles = requireOptionalNativeModule<PaseoFilesModule>("PaseoFiles");

/** Null where the binary has no PDF view. */
export const PdfView: ComponentType<PdfViewProps> | null = paseoFiles
  ? requireNativeView<PdfViewProps>("PaseoFiles")
  : null;
