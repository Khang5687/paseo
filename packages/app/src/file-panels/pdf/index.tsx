import { DocumentFrame } from "../document-frame";

/** The platform's own PDF viewer. */
export function PdfPages({ url }: { url: string; fileName: string }) {
  return <DocumentFrame url={url} testID="pdf-file-preview" />;
}
