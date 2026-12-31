import type { AttachmentMetadata } from "@/attachments/types";
import { photoEditorAvailable } from "./photo-editor";

/** The editor runs on iOS and Android and draws on a photo stored as a local file. */
export function canEditPhoto(metadata: AttachmentMetadata): boolean {
  return photoEditorAvailable && metadata.storageType === "native-file";
}
