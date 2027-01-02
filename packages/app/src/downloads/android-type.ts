import { File as FSFile, Paths } from "expo-file-system";

/**
 * Android's own type for the name's extension. A folder numbers a taken name before the extension
 * only when the two agree: with any other type "a.docx" becomes "a.docx (1)". Asked with a plain
 * name, because Android finds no extension in a path with accents, nor a type for ".DOCX".
 */
export function androidTypeOf(fileName: string): string {
  const extension = fileName.slice(fileName.lastIndexOf(".") + 1).toLowerCase();
  return new FSFile(Paths.cache, `name.${extension}`).type || "application/octet-stream";
}
