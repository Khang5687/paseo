import { writeFile } from "node:fs/promises";
import { basename } from "node:path";
import type { InlineAttachmentRef, UploadedFileAttachment } from "@getpaseo/protocol/messages";
import { createUploadFile } from "../file-upload/upload-location.js";

const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
};

/**
 * Pasted pictures reach the daemon as base64. Providers take that data as is, so the agent has
 * no file to copy into a project. Save each one as `image-<N>.<ext>` in the upload folder, with
 * N matching its `[Image #N]` label, and return them in image order as uploaded image files, so
 * the prompt notes name the path and history records name a file instead of its bytes.
 * Call once per message, before the prompt goes to any provider.
 */
export async function saveInlineImages(
  paseoHome: string,
  images: ReadonlyArray<{ data: string; mimeType: string }> | undefined,
  attachmentRefs: readonly InlineAttachmentRef[] | undefined,
): Promise<Array<UploadedFileAttachment & { role: "image" }> | undefined> {
  if (!images || images.length === 0) return undefined;
  const saved: Array<UploadedFileAttachment & { role: "image" }> = [];
  for (const [index, image] of images.entries()) {
    const label = attachmentRefs?.find((ref) => ref.imageIndex === index)?.label;
    const number = /#(\d+)$/.exec(label ?? "")?.[1] ?? String(index + 1);
    const extension = IMAGE_EXTENSIONS[image.mimeType.toLowerCase()] ?? "img";
    const fileName = `image-${number}.${extension}`;
    const file = await createUploadFile(paseoHome, fileName);
    const bytes = Buffer.from(image.data, "base64");
    await writeFile(file.path, bytes);
    saved.push({
      type: "uploaded_file",
      role: "image",
      id: file.id,
      fileName: basename(file.path),
      mimeType: image.mimeType,
      size: bytes.byteLength,
      path: file.path,
    });
  }
  return saved;
}
