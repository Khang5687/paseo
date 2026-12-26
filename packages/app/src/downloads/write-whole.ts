import { i18n } from "@/i18n/i18next";

const CHUNK_BYTES = 1024 * 1024;

export interface WholeFileSource {
  readonly size: number | null;
  open(): { readBytes(length: number): Uint8Array; close(): void };
}

export interface WholeFileTarget {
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
 */
export async function writeWhole(source: WholeFileSource, target: WholeFileTarget): Promise<void> {
  try {
    const reader = source.open();
    try {
      for (;;) {
        const bytes = reader.readBytes(CHUNK_BYTES);
        if (bytes.byteLength === 0) break;
        target.write(bytes, { append: true });
        // The file calls block the JS thread; let the screen breathe between them.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    } finally {
      reader.close();
    }
    if (target.size !== source.size) throw new Error(i18n.t("downloads.notWhole"));
  } catch (error) {
    try {
      target.delete();
    } catch {
      // The folder may be gone; the reason the save failed is what the owner needs.
    }
    throw error;
  }
}
