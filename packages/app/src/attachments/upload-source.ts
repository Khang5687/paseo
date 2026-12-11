import type { FileUploadSource } from "@getpaseo/client/internal/daemon-client";
import { getFileExtension } from "@/attachments/file-types";
import {
  copyDesktopAttachmentFile,
  deleteDesktopAttachmentFile,
} from "@/desktop/attachments/desktop-file-commands";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";

export type { FileUploadSource };

const READ_BLOCK_BYTES = 1024 * 1024;

export function uploadSourceFromBytes(bytes: Uint8Array): FileUploadSource {
  return {
    size: bytes.byteLength,
    read: async (offset, length) => bytes.subarray(offset, offset + length),
  };
}

/** A browser `File` or `Blob`, read one slice at a time. */
export function uploadSourceFromBlob(blob: Blob): FileUploadSource {
  return {
    size: blob.size,
    read: async (offset, length) =>
      new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
  };
}

/**
 * A file the desktop app picked or had dropped on it. The renderer may only read files in the
 * desktop-managed attachment folder, so the file is copied there first, then read in ranges.
 * The copy is removed once its last byte is read; an abandoned upload leaves it to the
 * attachment garbage collector.
 */
export async function uploadSourceFromDesktopPath(path: string): Promise<FileUploadSource> {
  const copy = await copyDesktopAttachmentFile({
    attachmentId: crypto.randomUUID(),
    sourcePath: path,
    extension: getFileExtension(path) || null,
  });
  return {
    size: copy.byteSize,
    read: async (offset, length) => {
      const bytes = await invokeDesktopCommand<Uint8Array>("read_file_range", {
        path: copy.path,
        offset,
        length,
      });
      if (offset + length >= copy.byteSize) {
        await deleteDesktopAttachmentFile({ path: copy.path });
      }
      return bytes;
    },
  };
}

/** The whole file, for callers that need every byte at once (small files only). */
export async function readUploadSourceBytes(source: FileUploadSource): Promise<Uint8Array> {
  const bytes = new Uint8Array(source.size);
  for (let offset = 0; offset < source.size; offset += READ_BLOCK_BYTES) {
    const length = Math.min(READ_BLOCK_BYTES, source.size - offset);
    bytes.set(await source.read(offset, length), offset);
  }
  return bytes;
}
