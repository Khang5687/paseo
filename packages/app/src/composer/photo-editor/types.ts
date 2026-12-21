import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AttachmentMetadata } from "@/attachments/types";
import type { NumberedEntry } from "./model";

/** What Done hands back to the composer. */
export interface PhotoEditResult {
  /** The edited photo, already stored; it takes the original's place in the draft. */
  photo: AttachmentMetadata;
  /** One full-resolution crop per close-up loop, in number order; they go after the photos. */
  closeUps: AttachmentMetadata[];
  /** The pins and close-ups in number order, for the message's "1: note" list. */
  numbered: NumberedEntry[];
  /** Something was drawn on the photo, not only cropped or turned. */
  marked: boolean;
  /** The number the next pin on this photo gets if it is edited again. */
  nextNumber: number;
}

export interface PhotoEditorAction {
  label: string;
  onPress: () => void;
  testID: string;
}

/** The chat's voice typing, for talk-while-you-point. */
export interface PhotoEditorDictation {
  client: DaemonClient | null;
  /** The chat's agent, so the daemon files the dictation with it. None in a draft composer. */
  agentId?: string;
  /** The host can take dictation now. */
  ready: boolean;
}

export interface PhotoEditorProps {
  /** The draft photo to edit; null keeps the editor closed. */
  metadata: AttachmentMetadata | null;
  /** Heading over the photo, such as "Photo 2". */
  title: string;
  /**
   * "modal" (the default) covers the app. "inline" fills its parent, as the control board's pad
   * does in the board's big area.
   */
  presentation?: "modal" | "inline";
  /** The Cancel and Done keys' words, where they do something else, such as Close and Send. */
  cancelLabel?: string;
  doneLabel?: string;
  /** One more key in the top bar, before Undo, such as the board pad's Blank page. */
  extraAction?: PhotoEditorAction;
  /** The first pin number: numbers an earlier edit already drew on this photo are skipped. */
  firstNumber: number;
  dictation: PhotoEditorDictation;
  /** Closed without a new file: the draft keeps its photo. */
  onCancel: () => void;
  onSaved: (result: PhotoEditResult) => void;
  onSaveFailed: (message: string) => void;
}
