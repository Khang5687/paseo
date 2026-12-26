import { i18n } from "@/i18n/i18next";
import { folderWriteProblem } from "./problem";

const CHUNK_BYTES = 1024 * 1024;

export interface WholeFileSource {
  readonly size: number | null;
  open(): { readBytes(length: number): Uint8Array; close(): void };
}

export interface WholeFileTarget {
  /** True for a file only. */
  readonly exists: boolean;
  readonly size: number | null;
  write(bytes: Uint8Array, options: { append: true }): void;
  delete(): void;
}

/**
 * Writes `source` into `target`, an empty document in a folder Android's picker gave us, and
 * proves every byte is there. When one is not, the document goes and the save fails, so an empty
 * or cut file is never called saved.
 *
 * `File.copy(target, { overwrite: true })` cannot do this: expo-file-system deletes the document
 * first and then writes to the address of the deleted one. Each write here opens and closes the
 * document, because a `FileHandle` on a `content://` document can lose its descriptor to the
 * garbage collector halfway through a big file.
 *
 * The file calls block the JS thread, so `breathe` runs between them. It must also answer while
 * the app is in the background, which a timer does not: React Native fires those on screen frames.
 */
export async function writeWhole(
  source: WholeFileSource,
  target: WholeFileTarget,
  breathe: () => Promise<unknown>,
): Promise<void> {
  try {
    const reader = source.open();
    try {
      for (;;) {
        const bytes = reader.readBytes(CHUNK_BYTES);
        if (bytes.byteLength === 0) break;
        target.write(bytes, { append: true });
        await breathe();
      }
    } finally {
      reader.close();
    }
  } catch (error) {
    removeCutFile(target);
    throw folderWriteProblem(error);
  }
  if (target.size !== source.size) {
    removeCutFile(target);
    throw new Error(i18n.t("downloads.notWhole"));
  }
}

function removeCutFile(target: WholeFileTarget): void {
  try {
    // Android can answer with the folder itself for an address it no longer knows, and deleting
    // a folder deletes all that is in it.
    if (target.exists) target.delete();
  } catch {
    // The folder may be gone; the reason the save failed is what the owner needs.
  }
}
