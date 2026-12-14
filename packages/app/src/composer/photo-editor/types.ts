import type { AttachmentMetadata } from "@/attachments/types";

export interface PhotoEditorProps {
  /** The draft photo to edit; null keeps the editor closed. */
  metadata: AttachmentMetadata | null;
  /** Heading over the photo, such as "Photo 2". */
  title: string;
  /** Closed without a new file: the draft keeps its photo. */
  onCancel: () => void;
  /** The edited photo, already stored; it takes the original's place in the draft. */
  onSaved: (edited: AttachmentMetadata) => void;
  onSaveFailed: (message: string) => void;
}
