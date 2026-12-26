import { uploadSourceFromDesktopPath } from "@/attachments/desktop-upload-source";
import { isRasterImageFile, isRasterImagePath } from "@/attachments/file-types";
import {
  selectedFileFromDesktopPath,
  selectedFileFromWebFile,
  type SelectedFile,
} from "@/attachments/selected-file";
import type { FileUploadSource } from "@/attachments/upload-source";
import type { DroppedItem } from "@/components/file-drop/types";

interface DroppedAttachmentsRuntime {
  openDesktopFile(path: string): Promise<FileUploadSource>;
}

const defaultRuntime: DroppedAttachmentsRuntime = {
  openDesktopFile: uploadSourceFromDesktopPath,
};

export function droppedItemsToSelectedFiles(
  items: DroppedItem[],
  runtime: DroppedAttachmentsRuntime = defaultRuntime,
): SelectedFile[] {
  const files: SelectedFile[] = [];

  for (const item of items) {
    if (item.kind === "web-file") {
      if (isRasterImageFile(item.file)) {
        continue;
      }
      files.push(selectedFileFromWebFile(item.file));
      continue;
    }

    if (item.isDirectory || isRasterImagePath(item.path)) {
      continue;
    }
    files.push(selectedFileFromDesktopPath(item.path, runtime.openDesktopFile));
  }

  return files;
}
