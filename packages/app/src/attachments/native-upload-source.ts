import { File } from "expo-file-system";
import type { FileUploadSource } from "@/attachments/upload-source";

/** A file on the phone, read through a file handle so it never sits whole in memory. */
export function uploadSourceFromNativeUri(uri: string): FileUploadSource {
  const file = new File(uri);
  return {
    size: file.size,
    read: async (offset, length) => {
      const handle = file.open();
      try {
        handle.offset = offset;
        return handle.readBytes(length);
      } finally {
        handle.close();
      }
    },
  };
}
