import type { AttachmentMetadata } from "@/attachments/types";

/** Web has no photo editor (docs/photo-edit.md), so nothing asks for a page to draw on. */
export async function makeBlankPage(): Promise<AttachmentMetadata> {
  throw new Error("The blank page needs the photo editor, which web does not have");
}
