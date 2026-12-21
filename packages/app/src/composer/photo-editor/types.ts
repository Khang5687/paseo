import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AttachmentMetadata } from "@/attachments/types";

/** What Done hands back to the composer. */
export interface PhotoEditResult {
  /** The edited photo, already stored; it takes the original's place in the draft. */
  photo: AttachmentMetadata;
  /** One full-resolution crop per close-up loop, in number order; they go right after the photo. */
  closeUps: AttachmentMetadata[];
  /** "1: note" lines for the pins and close-ups, for the message; empty without any. */
  noteList: string;
  /** The number the next pin on this photo gets if it is edited again. */
  nextNumber: number;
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
  /** The first pin number: numbers an earlier edit already drew on this photo are skipped. */
  firstNumber: number;
  dictation: PhotoEditorDictation;
  /** Closed without a new file: the draft keeps its photo. */
  onCancel: () => void;
  onSaved: (result: PhotoEditResult) => void;
  onSaveFailed: (message: string) => void;
}
