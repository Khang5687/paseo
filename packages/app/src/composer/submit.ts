import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";

import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { i18n } from "@/i18n/i18next";

export function describeSendError(error: unknown, failedToSendMessage?: string): string {
  // A lost connection reads as raw transport text ("Transport closed (code 1005)"), so say it in
  // plain words. A message that never left (no "unknown" outcome) is not on the host; the text
  // stays in the box. One that left may have run there, so its delivery is unconfirmed.
  if (error instanceof DaemonConnectionError && error.code === "DAEMON_CONNECTION_LOST") {
    return error.outcome === "unknown"
      ? i18n.t("composer.errors.sendConnectionLost")
      : i18n.t("composer.errors.notSentHostReconnecting");
  }
  // The host's answer to a repeated send whose first try it cannot account for.
  if (error instanceof Error && error.message === "agent_request_outcome_unknown") {
    return i18n.t("composer.errors.sendConnectionLost");
  }
  if (error instanceof Error) return error.message;
  return failedToSendMessage ?? i18n.t("composer.errors.failedToSend");
}

export type AgentInputSubmitResult = "noop" | "queued" | "submitted" | "failed";

function collectManagedAttachmentIds(attachments: readonly unknown[]): string[] {
  const ids: string[] = [];
  for (const attachment of attachments) {
    if (typeof attachment !== "object" || attachment === null || !("kind" in attachment)) {
      continue;
    }
    if (
      attachment.kind === "image" &&
      "metadata" in attachment &&
      typeof attachment.metadata === "object" &&
      attachment.metadata !== null &&
      "id" in attachment.metadata &&
      typeof attachment.metadata.id === "string"
    ) {
      ids.push(attachment.metadata.id);
      continue;
    }
    if (
      attachment.kind === "browser_element" &&
      "attachment" in attachment &&
      typeof attachment.attachment === "object" &&
      attachment.attachment !== null &&
      "screenshot" in attachment.attachment &&
      typeof attachment.attachment.screenshot === "object" &&
      attachment.attachment.screenshot !== null &&
      "id" in attachment.attachment.screenshot &&
      typeof attachment.attachment.screenshot.id === "string"
    ) {
      ids.push(attachment.attachment.screenshot.id);
    }
  }
  return ids;
}

interface AgentInputDelivery<TAttachment> {
  message: string;
  /** `message` with the phone keyboard's last letter in it, once that is there. */
  finalMessage?: Promise<string>;
  attachments: TAttachment[];
  /** Frees the box for the next message before this one's end: the to-send list has it. */
  letGo: () => void;
}

export interface AgentInputSubmitActionInput<TAttachment> {
  message: string;
  /** See `AgentInputDelivery`. */
  finalMessage?: Promise<string>;
  attachments: TAttachment[];
  hasExternalContent?: boolean;
  allowEmptySubmit?: boolean;
  submitBehavior?: "clear" | "preserve-and-lock";
  forceSend?: boolean;
  isAgentRunning: boolean;
  canSubmit: boolean;
  /** Resolves once the host has the message in its queue. */
  queueMessage: (input: AgentInputDelivery<TAttachment>) => Promise<void>;
  submitMessage: (input: AgentInputDelivery<TAttachment>) => Promise<void>;
  clearDraft: (lifecycle: "sent" | "abandoned") => void;
  /** Empties the box: the message is on its way. */
  clearInput: () => void;
  /** Hands back a message that was not sent. The box may hold newer words, which stay. */
  returnToInput: (input: { message: string; attachments: TAttachment[] }) => void;
  getDraftRevision: () => number;
  setSendError: (message: string | null) => void;
  setIsProcessing: (isProcessing: boolean) => void;
  onSubmitError?: (error: unknown) => void;
  failedToSendMessage?: string;
}

export async function submitAgentInput<TAttachment>(
  input: AgentInputSubmitActionInput<TAttachment>,
): Promise<AgentInputSubmitResult> {
  const trimmedMessage = input.message.trim();
  const attachments = input.attachments;
  const shouldClearOnSubmit = input.submitBehavior !== "preserve-and-lock";

  if (
    !trimmedMessage &&
    attachments.length === 0 &&
    !input.hasExternalContent &&
    !input.allowEmptySubmit
  ) {
    return "noop";
  }

  if (!input.canSubmit) {
    return "noop";
  }

  const shouldQueue = input.isAgentRunning && !input.forceSend;

  // Retain local attachment files before clearing the draft so scheduled GC cannot
  // delete them while delivery is in flight (especially queued sends that add no
  // timeline row) or before a failed send restores them to the composer.
  const releaseAttachments = collectManagedAttachmentIds(attachments).map((id) =>
    retainAttachmentForGarbageCollection(id),
  );

  try {
    // Clear immediately so the submitted timeline row and composer state stay in sync.
    if (shouldClearOnSubmit) {
      input.clearInput();
    }
    const submittedRevision = shouldClearOnSubmit ? input.getDraftRevision() : null;
    input.setSendError(null);
    input.setIsProcessing(true);
    // Once: by the end of this send the box may be busy with another.
    let isHeld = true;
    const letGo = () => {
      if (isHeld) input.setIsProcessing(false);
      isHeld = false;
    };

    try {
      const deliver = shouldQueue ? input.queueMessage : input.submitMessage;
      await deliver({
        message: trimmedMessage,
        finalMessage: input.finalMessage,
        attachments,
        letGo,
      });
      if (!shouldClearOnSubmit || input.getDraftRevision() === submittedRevision) {
        input.clearDraft("sent");
      }
      letGo();
      return shouldQueue ? "queued" : "submitted";
    } catch (error) {
      input.onSubmitError?.(error);
      if (shouldClearOnSubmit) {
        const message = (await input.finalMessage) ?? trimmedMessage;
        input.returnToInput({ message, attachments });
      }
      if (!(error instanceof SubmitErrorShownByCaller)) {
        input.setSendError(describeSendError(error, input.failedToSendMessage));
      }
      letGo();
      return "failed";
    }
  } finally {
    for (const release of releaseAttachments) {
      release();
    }
  }
}
/**
 * A rejection whose message the caller already shows through the composer's `error` prop. The
 * composer restores the draft and keeps no copy of the message.
 */
export class SubmitErrorShownByCaller extends Error {}
