import type {
  UploadedFileAttachment,
  VoiceAttachMediaResponsePayload,
} from "@getpaseo/protocol/messages";
import type { ImageUploadClient } from "@/attachments/service";
import { FILE_UPLOAD_MAX_BYTES } from "@/attachments/upload-limit";
import type { PickedImageAttachmentInput } from "@/hooks/image-attachment-picker";

// What a spoken "attach a photo" uploads. Pictures go up as the composer's image button sends them
// (`role: "image"`, so the agent sees them); videos as its file button sends files (a path the
// agent can open). The picker itself is in voice-attach-media.ts.

/** One picked item, before upload. */
export type VoiceMediaItem =
  | { kind: "image"; image: PickedImageAttachmentInput }
  | {
      kind: "video";
      fileName: string;
      mimeType: string;
      /** Known before reading, so a 2 GB video is refused without loading it. */
      size: number | null;
      readBytes: () => Promise<Uint8Array>;
    };

export type VoiceMediaAnswer = Omit<VoiceAttachMediaResponsePayload, "requestId">;

interface VoiceMediaUploader {
  uploadFile: ImageUploadClient["uploadFile"];
  /** Pictures, uploaded as the composer sends them. */
  uploadImages: (images: PickedImageAttachmentInput[]) => Promise<UploadedFileAttachment[]>;
}

/**
 * Uploads the picked items. A video over `FILE_UPLOAD_MAX_BYTES` is left out and named in
 * `tooLarge`; a failed upload sets `failed` and keeps what already went up.
 */
export async function uploadVoiceMedia(
  input: VoiceMediaUploader & { items: readonly VoiceMediaItem[] },
): Promise<VoiceMediaAnswer> {
  const attachments: UploadedFileAttachment[] = [];
  const tooLarge: string[] = [];
  let failed = false;
  const images = input.items.flatMap((item) => (item.kind === "image" ? [item.image] : []));
  try {
    if (images.length > 0) attachments.push(...(await input.uploadImages(images)));
    for (const item of input.items) {
      if (item.kind !== "video") continue;
      if (item.size !== null && item.size > FILE_UPLOAD_MAX_BYTES) {
        tooLarge.push(item.fileName);
        continue;
      }
      const bytes = await item.readBytes();
      if (bytes.byteLength > FILE_UPLOAD_MAX_BYTES) {
        tooLarge.push(item.fileName);
        continue;
      }
      const response = await input.uploadFile({
        fileName: item.fileName,
        mimeType: item.mimeType,
        bytes,
      });
      if (response.error || !response.file) throw new Error(response.error ?? "Upload failed.");
      attachments.push(response.file);
    }
  } catch (error) {
    console.error("[VoiceAttachMedia] Upload failed", error);
    failed = true;
  }
  return {
    attachments,
    ...(tooLarge.length > 0 ? { tooLarge } : {}),
    ...(failed ? { failed: true } : {}),
  };
}

/** Picks and uploads; every outcome becomes an answer for the daemon, which speaks it. */
export async function answerVoiceMediaPick(
  input: VoiceMediaUploader & { pick: () => Promise<VoiceMediaItem[] | null> },
): Promise<VoiceMediaAnswer> {
  let items: VoiceMediaItem[] | null;
  try {
    items = await input.pick();
  } catch (error) {
    console.error("[VoiceAttachMedia] Picker failed", error);
    return { attachments: [], failed: true };
  }
  if (!items || items.length === 0) return { attachments: [] };
  return await uploadVoiceMedia({ ...input, items });
}
