import { Directory, File as FSFile, FileMode, Paths } from "expo-file-system";
import { getInfoAsync } from "expo-file-system/legacy";
import { Platform } from "react-native";
import { i18n } from "@/i18n/i18next";
import { paseoFiles } from "../../modules/paseo-files";
import { androidTypeOf } from "./android-type";
import { saveToChosenFolder } from "./chosen-folder";
import { discardDownloadTargetFile, resolveDownloadTargetFile } from "./cache-file";
import { sanitizeDownloadFileName, uniqueFileName } from "./file-names";
import { pickDirectory } from "./folder";
import { folderWriteProblem } from "./problem";
import { shareFileUri } from "./share-file";
import { saveToSystemDownloads, SYSTEM_DOWNLOADS_NAME } from "./system-downloads";
import type { FolderProblem, SaveOutcome, SaveRequest } from "./types";
import { writeWhole } from "./write-whole";

/** The folder inside the app's Documents that the Files app shows on iOS (Info.plist sharing keys). */
const IOS_SAVE_DIRECTORY = "Downloads";

/**
 * iOS and Android. "Ask" opens the system's own destination UI: the share sheet on iOS (it has
 * Save to Files and Save Video), a folder picker on Android. "Don't ask" saves to a place the
 * owner can open without Paseo: the app's folder in the Files app on iOS; on Android the folder
 * picked in Settings, else Downloads/Paseo.
 */
export async function saveFile(request: SaveRequest): Promise<SaveOutcome> {
  const cached = await toCacheFile(request);
  // What never arrived whole must not be handed on as the file.
  if (request.byteLength !== null && cached.size !== request.byteLength) {
    discardDownloadTargetFile(cached);
    throw new Error(i18n.t("downloads.notWhole"));
  }
  if (Platform.OS === "ios") {
    return request.preferences.askWhere
      ? shareFile(cached, request)
      : saveToFilesApp(cached, request.fileName);
  }
  try {
    return await saveToAndroidFolder(cached, request);
  } finally {
    discardDownloadTargetFile(cached);
  }
}

async function toCacheFile({ content, fileName }: SaveRequest): Promise<FSFile> {
  if (content instanceof Uint8Array) {
    const file = resolveDownloadTargetFile(fileName);
    file.write(content);
    return file;
  }
  if ("uri" in content) {
    return new FSFile(content.uri);
  }
  throw new Error("A Blob cannot be saved on a phone.");
}

function nameExists(directory: Directory, name: string): boolean {
  return new FSFile(directory, name).exists;
}

async function shareFile(file: FSFile, { fileName, mimeType }: SaveRequest): Promise<SaveOutcome> {
  await shareFileUri(file.uri, mimeType, fileName);
  return { kind: "handedOff" };
}

async function saveToFilesApp(file: FSFile, fileName: string): Promise<SaveOutcome> {
  const directory = new Directory(Paths.document, IOS_SAVE_DIRECTORY);
  directory.create({ intermediates: true, idempotent: true });
  const name = uniqueFileName(fileName, (candidate) => nameExists(directory, candidate));
  await file.move(new FSFile(directory, name));
  return { kind: "saved", where: i18n.t("downloads.iosFolder"), revealPath: null };
}

async function saveToAndroidFolder(file: FSFile, request: SaveRequest): Promise<SaveOutcome> {
  const { preferences } = request;
  if (!preferences.askWhere) {
    const stored = preferences.folderUri ? new Directory(preferences.folderUri) : null;
    const native = paseoFiles;
    if (native) {
      if (!stored) return saveToDownloadsFolder(file, request);
      return saveToChosenFolder({
        find: () => native.findFolder(stored.uri),
        save: () => writeIntoFolder(stored, file, request),
        saveElsewhere: (problem) => saveToDownloadsFolder(file, request, problem),
        forget: () => preferences.onFolderGone?.(),
      });
    }
    // A binary without the module has no shared folder to fall back to: choose one below.
    if (stored && directoryIsUsable(stored)) {
      return writeIntoFolder(stored, file, request);
    }
  }
  const picked = await pickDirectory();
  if (!picked) {
    return { kind: "cancelled" };
  }
  if (!preferences.askWhere) {
    preferences.onFolderPicked?.(picked.uri);
  }
  return writeIntoFolder(picked, file, request);
}

async function saveToDownloadsFolder(
  file: FSFile,
  { fileName, mimeType }: SaveRequest,
  folderProblem?: FolderProblem,
): Promise<SaveOutcome> {
  return {
    kind: "saved",
    where: SYSTEM_DOWNLOADS_NAME,
    revealPath: null,
    openWith: {
      uri: await saveToSystemDownloads(file, sanitizeDownloadFileName(fileName)),
      mimeType,
    },
    ...(folderProblem ? { folderProblem } : {}),
  };
}

function directoryIsUsable(directory: Directory): boolean {
  try {
    return directory.exists;
  } catch {
    return false;
  }
}

function newDocument(directory: Directory, name: string): FSFile {
  try {
    return directory.createFile(name, androidTypeOf(name));
  } catch (error) {
    throw folderWriteProblem(error);
  }
}

async function writeIntoFolder(
  directory: Directory,
  file: FSFile,
  { fileName, mimeType }: SaveRequest,
): Promise<SaveOutcome> {
  // The folder numbers the name itself when it is taken.
  const name = sanitizeDownloadFileName(fileName);
  return {
    kind: "saved",
    where: directory.name,
    revealPath: null,
    openWith: { uri: await writeDocument(directory, file, name), mimeType },
  };
}

async function writeDocument(directory: Directory, file: FSFile, name: string): Promise<string> {
  if (paseoFiles) {
    try {
      return await paseoFiles.saveToFolder(
        file.uri,
        file.size,
        directory.uri,
        name,
        androidTypeOf(name),
      );
    } catch (error) {
      throw folderWriteProblem(error);
    }
  }
  // A binary without the module.
  const target = newDocument(directory, name);
  await writeWhole(
    { size: file.size, open: () => file.open(FileMode.ReadOnly) },
    target,
    // Any small native call does; its answer comes from another thread, also in the background.
    () => getInfoAsync(file.uri),
  );
  return target.uri;
}
