import type { AttachmentMetadata } from "@/attachments/types";

export async function makeBlankPage(): Promise<AttachmentMetadata> {
  throw new Error("The blank page needs the photo editor, which the GPUI build does not have");
}
