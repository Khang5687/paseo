import { Directory, File as FSFile, Paths } from "expo-file-system";
import { sanitizeDownloadFileName } from "./file-names";

const HANDED_OUT_DIRECTORY = "handed-out";
const KEEP_MS = 24 * 60 * 60 * 1000;

/**
 * A place in the app cache for a file on its way to a folder or to another app, under its own
 * name: that name is what the folder and the other app show. Each file gets a directory of its
 * own, so two files of one name never meet. An app may still read what it was handed, so files
 * go a day later, when the next one is made.
 */
export function resolveDownloadTargetFile(fileName: string): FSFile {
  const root = new Directory(Paths.cache, HANDED_OUT_DIRECTORY);
  root.create({ intermediates: true, idempotent: true });
  const now = Date.now();
  for (const old of root.list()) {
    if (now - Number.parseInt(old.name, 10) > KEEP_MS) old.delete();
  }
  const directory = new Directory(root, `${now}-${Math.random().toString(36).slice(2, 9)}`);
  directory.create();
  return new FSFile(directory, sanitizeDownloadFileName(fileName));
}

/** Removes a file made by `resolveDownloadTargetFile` once nothing needs it. */
export function discardDownloadTargetFile(file: FSFile): void {
  if (file.parentDirectory.exists) file.parentDirectory.delete();
}
