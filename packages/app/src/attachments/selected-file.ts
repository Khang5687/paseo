import { getMimeTypeFromPath } from "@/attachments/file-types";
import {
  uploadSourceFromBlob,
  uploadSourceFromDesktopPath,
  type FileUploadSource,
} from "@/attachments/upload-source";

export interface SelectedFile {
  fileName: string;
  mimeType: string;
  /** Opens the file for ranged reads; nothing is read until the upload asks for it. */
  openSource(): Promise<FileUploadSource>;
}

export function selectedFileFromWebFile(file: File): SelectedFile {
  return {
    fileName: file.name,
    mimeType: file.type || getMimeTypeFromPath(file.name),
    openSource: async () => uploadSourceFromBlob(file),
  };
}

export function selectedFileFromDesktopPath(path: string, fileName: string): SelectedFile {
  return {
    fileName,
    mimeType: getMimeTypeFromPath(path),
    openSource: () => uploadSourceFromDesktopPath(path),
  };
}
