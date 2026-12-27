import {
  createExpoAttachmentFileSystem,
  type AttachmentFileSystem,
} from "@/attachments/attachment-file-system";
import type { FileUploadSource } from "@/attachments/upload-source";
import { pathToFileUri } from "@/attachments/utils";

type DesktopByteReaderFileSystem = Pick<AttachmentFileSystem, "getInfo" | "readBytes">;

let defaultFileSystem: DesktopByteReaderFileSystem | null = null;

function getDefaultFileSystem(): DesktopByteReaderFileSystem {
  defaultFileSystem ??= createExpoAttachmentFileSystem();
  return defaultFileSystem;
}

/**
 * GPUI desktop implementation: reads local OS file paths directly through the GPUI
 * `expo-file-system` adapter (`@react-native-gpui/fs`) instead of Electron IPC. The adapter has no
 * ranged reads, so the first read loads the file; its size is known before that.
 */
export async function uploadSourceFromDesktopPath(
  path: string,
  fileSystem: DesktopByteReaderFileSystem = getDefaultFileSystem(),
): Promise<FileUploadSource> {
  const uri = pathToFileUri(path);
  const info = await fileSystem.getInfo(uri);
  if (!info.exists) {
    throw new Error(`File does not exist: ${path}`);
  }
  if (info.isDirectory) {
    throw new Error(`Cannot read directory as file: ${path}`);
  }
  let loading: Promise<Uint8Array> | null = null;
  const load = () => (loading ??= fileSystem.readBytes(uri));
  return {
    size: info.size ?? (await load()).byteLength,
    read: async (offset, length) => (await load()).subarray(offset, offset + length),
  };
}
