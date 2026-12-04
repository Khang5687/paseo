import { File as FSFile, Paths } from "expo-file-system";
import { i18n } from "@/i18n/i18next";
import { uniqueFileName } from "./file-names";

/** A free path in the app cache for a download, named like the original file. */
export function resolveDownloadTargetFile(fileName: string): FSFile {
  const directory = Paths.cache ?? Paths.document;
  if (!directory) {
    throw new Error(i18n.t("downloads.noDirectory"));
  }
  return new FSFile(
    directory,
    uniqueFileName(fileName, (name) => new FSFile(directory, name).exists),
  );
}
