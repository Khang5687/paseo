import type { ActiveTurnBehavior } from "@getpaseo/protocol/messages";
import type { AttachmentMetadata, ComposerAttachment } from "@/attachments/types";

export type ImageAttachment = AttachmentMetadata;

export interface MessagePayload {
  text: string;
  attachments: ComposerAttachment[];
  cwd: string;
  forceSend?: boolean;
  /** How a send lands on a running turn; the send action that produced it decides. */
  activeTurnBehavior?: ActiveTurnBehavior;
  /**
   * Some of the text came from the message box mic. A chat send, and the first message of a new
   * chat, wrap it in the spoken-input tag so the agent knows words may be misheard.
   */
  spoken?: boolean;
  /**
   * The text once the phone's keyboard has handed over its last letter. The message shows at once;
   * what goes to the host waits for this.
   */
  finalText?: Promise<string>;
}

/**
 * Text the draft owner hands the editor. `hydrated` is the owner's answer to a mount:
 * the draft's text as persisted or still pending from the editor that unmounted.
 * `remote` is text another device wrote; the editor keeps its caret where it was.
 */
export interface TextReplacement {
  kind: "initial" | "hydrated" | "replace" | "remote";
  key: string;
  /** The draft the text belongs to. The editor never carries one draft's input into another. */
  documentKey: string;
  text: string;
  /** The text came in above his own, so the caret stays where it was in his words. */
  isAboveCaret?: boolean;
}
