import { getFileExtension } from "@/attachments/file-types";
import type { FileUploadSource } from "@/attachments/upload-source";
import {
  copyDesktopAttachmentFile,
  deleteDesktopAttachmentFile,
} from "@/desktop/attachments/desktop-file-commands";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";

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
