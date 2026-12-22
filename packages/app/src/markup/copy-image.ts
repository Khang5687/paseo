import type { AttachmentMetadata } from "@/attachments/types";
import {
  persistAttachmentFromBytes,
  persistAttachmentFromDataUrl,
  persistAttachmentFromFileUri,
} from "@/attachments/service";

/**
 * A picture shown in the chat, copied into this device's attachment store so the photo editor can
 * open it. Host pictures are already local files by the time they show; a web picture is
 * downloaded.
 */
export async function copyImageForMarkUp(uri: string): Promise<AttachmentMetadata> {
  if (uri.startsWith("data:")) return await persistAttachmentFromDataUrl({ dataUrl: uri });
  if (/^https?:/i.test(uri)) {
    const response = await fetch(uri);
    if (!response.ok) throw new Error(`Could not download the picture (${response.status})`);
    return await persistAttachmentFromBytes({
      bytes: new Uint8Array(await response.arrayBuffer()),
      mimeType: response.headers.get("content-type") ?? undefined,
    });
  }
  return await persistAttachmentFromFileUri({ uri });
}
