import { PdfView } from "../../../modules/paseo-files";

/** Android's WebView has no PDF viewer; the app's own view needs a binary that has it. */
export const canShowPdf: boolean = PdfView !== null;
