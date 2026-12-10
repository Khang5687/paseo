import { Directory, File, Paths } from "expo-file-system";
import type { KeptDictationBackend } from "./backend.types";

// The document directory, not the cache: the OS may clear the cache, and this audio exists only here.
const DIRECTORY_NAME = "kept-dictations";
const FILE_SUFFIX = ".json";

function keptDirectory(): Directory {
  return new Directory(Paths.document, DIRECTORY_NAME);
}

function keptFile(key: string): File {
  return new File(keptDirectory(), `${encodeURIComponent(key)}${FILE_SUFFIX}`);
}

function isKeptFile(entry: Directory | File): entry is File {
  return entry instanceof File && entry.name.endsWith(FILE_SUFFIX);
}

/** One JSON file per kept dictation; a rewrite moves its modification time forward. */
export function createKeptDictationBackend(): KeptDictationBackend {
  return {
    async read(key) {
      const file = keptFile(key);
      if (!file.exists) {
        return null;
      }
      return JSON.parse(await file.text());
    },
    async write(dictation) {
      keptDirectory().create({ intermediates: true, idempotent: true });
      keptFile(dictation.key).write(JSON.stringify(dictation));
    },
    async remove(key) {
      const file = keptFile(key);
      if (file.exists) {
        file.delete();
      }
    },
    async listKeysOldestFirst() {
      const directory = keptDirectory();
      if (!directory.exists) {
        return [];
      }
      const files = directory.list().filter(isKeptFile);
      files.sort((a, b) => (a.lastModified ?? 0) - (b.lastModified ?? 0));
      return files.map((file) => decodeURIComponent(file.name.slice(0, -FILE_SUFFIX.length)));
    },
  };
}
