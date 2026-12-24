import type { ReactNode } from "react";
import type { AttachmentMetadata } from "@/attachments/types";

/** What an attachment shows before its name: a pre-sized glyph, or the image itself. */
export type AttachmentLead =
  | { type: "icon"; icon: ReactNode }
  // `metadata` is null while the host's copy of the image is still being fetched.
  | { type: "image"; metadata: AttachmentMetadata | null };

/** What tapping an attachment does. Images open in the viewer the attachment views own. */
export type AttachmentOpen =
  | { type: "image"; metadata: AttachmentMetadata }
  // `opensModal`: what it opens is a modal, so it waits for the list to leave first.
  | { type: "call"; run: () => void; opensModal?: boolean };

/** What the summary counts an attachment as: images together, files by type, the rest by name. */
export type AttachmentKind =
  | { type: "image" }
  | { type: "file"; fileType: string }
  | { type: "other"; name: string };

/**
 * One attachment, in the terms every compact view shares: the chip, the summary and the list
 * all draw from this, before and after a message is sent. Sent attachments have no `onRemove`.
 */
export interface AttachmentEntry {
  key: string;
  lead: AttachmentLead;
  title: string;
  /**
   * The end of the name, kept whole when a long `title` is cut, such as " · exit 0". When it is set,
   * even to "", a long name is cut before the short ones beside it.
   */
  titleEnd?: string;
  /** Shown after the name, such as "CSV". Empty when the attachment has none. */
  type: string;
  /** What the list shows beneath the name when it says more than `type`, such as a file's path. */
  detail?: string;
  kind: AttachmentKind;
  open: AttachmentOpen | null;
  openLabel: string;
  onRemove: (() => void) | null;
  removeLabel: string;
  testID?: string;
  /** A chip that reports a failure, such as a run that did not end with exit 0, reads red. */
  tone?: "danger";
}
