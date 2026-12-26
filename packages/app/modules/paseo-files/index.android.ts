import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ComponentType } from "react";
import type { PaseoFilesModule, PdfViewProps } from "./index";

/** Null on an Android binary built before the module. */
export const paseoFiles = requireOptionalNativeModule<PaseoFilesModule>("PaseoFiles");

/** Draws a PDF with Android's own engine; null where the binary has no PDF view. */
export const PdfView: ComponentType<PdfViewProps> | null = paseoFiles
  ? requireNativeView<PdfViewProps>("PaseoFiles")
  : null;
