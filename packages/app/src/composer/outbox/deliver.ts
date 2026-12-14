import type { UploadedFileAttachment } from "@getpaseo/protocol/messages";
import type { AttachmentMetadata } from "@/attachments/types";
import { uploadImageAttachment } from "@/attachments/service";
import type { ComposerSendClient } from "@/composer/actions";
import { remapImageRefsToUploadedAttachments } from "@/composer/attachments/inline-refs";
import { splitComposerAttachmentsForSubmit } from "@/composer/attachments/submit";
import { agentMessageText } from "@/composer/spoken-text";
import {
  findMessageDelivery,
  isQueuedDeliveryResult,
  type DeliveryCheckClient,
  type MessageDelivery,
} from "@/composer/submission/delivery";
import { isTransientSendError, OutboxOfflineError, type OutboxEntry } from "./model";

/** The part of a host client a to-send list delivery uses. */
export type OutboxClient = DeliveryCheckClient &
  Pick<ComposerSendClient, "sendAgentMessage"> & {
    uploadFile: (
      input: Parameters<ComposerSendClient["uploadFile"]>[0],
    ) => Promise<{ file: UploadedFileAttachment | null; error: string | null }>;
  };

export interface OutboxDeliveryPorts {
  /**
   * Resolves with a connected client, or null once the host has been away for `timeoutMs` while
   * the app was open. Time with the app in the background does not count.
   */
  waitForClient: (timeoutMs: number) => Promise<OutboxClient | null>;
  readBytes: (image: AttachmentMetadata) => Promise<Uint8Array>;
  uploadLimitBytes: () => Promise<number>;
  /** Saves the entry's progress so a restart resumes it. */
  save: (entry: OutboxEntry) => void;
  offlineMessage: string;
}

/**
 * How long the host may stay away, with the app open, before the send counts as failed. The same
 * wait as a send whose answer was lost (DELIVERY_CHECK_TIMEOUT_MS).
 */
export const OUTBOX_OFFLINE_LIMIT_MS = 5 * 60_000;

// A host that keeps dropping the connection in the middle of the send is not going to take it.
const MAX_ATTEMPTS = 20;

/**
 * Uploads the entry's photos and sends the message, picking up after a lost connection: photos
 * already on the host are not uploaded again, and once the message went out the host is asked
 * whether it took it before it is sent again. Resolves when the host ran it (`delivered`) or
 * queued it; throws a real failure, or `OutboxOfflineError` when the host stays away.
 */
export async function deliverOutboxEntry(
  initial: OutboxEntry,
  ports: OutboxDeliveryPorts,
  offlineLimitMs = OUTBOX_OFFLINE_LIMIT_MS,
): Promise<Exclude<MessageDelivery, "missing">> {
  let entry = initial;
  // Progress made before a drop is kept for the next try, not only saved for a restart.
  const save = (next: OutboxEntry) => {
    entry = next;
    ports.save(next);
  };
  let lastError: unknown = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const client = await ports.waitForClient(offlineLimitMs);
    if (!client) throw new OutboxOfflineError(ports.offlineMessage);
    try {
      if (entry.sendStarted) {
        const delivery = await findMessageDelivery(client, {
          agentId: entry.agentId,
          clientMessageId: entry.id,
          since: entry.since,
        });
        if (delivery !== "missing") return delivery;
      }
      await uploadRemainingPhotos(client, entry, ports, save);
      if (!entry.sendStarted) save({ ...entry, sendStarted: true });
      return isQueuedDeliveryResult(await sendOutboxMessage(client, entry))
        ? "queued"
        : "delivered";
    } catch (error) {
      if (!isTransientSendError(error)) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

async function uploadRemainingPhotos(
  client: OutboxClient,
  initial: OutboxEntry,
  ports: OutboxDeliveryPorts,
  save: (entry: OutboxEntry) => void,
): Promise<void> {
  const images = initial.attachments.flatMap((attachment) =>
    attachment.kind === "image" ? [attachment.metadata] : [],
  );
  if (initial.uploads.length >= images.length) return;
  const uploads = [...initial.uploads];
  const limitBytes = await ports.uploadLimitBytes();
  for (const attachment of images.slice(uploads.length)) {
    uploads.push(
      await uploadImageAttachment({ client, attachment, limitBytes, readBytes: ports.readBytes }),
    );
    // A fresh copy each time: the saved entry must not change under the store.
    save({ ...initial, uploads: [...uploads] });
  }
}

function sendOutboxMessage(client: OutboxClient, entry: OutboxEntry): Promise<unknown> {
  const wire = splitComposerAttachmentsForSubmit(entry.attachments, {
    format: entry.attachmentSubmitFormat,
  });
  const uploaded = entry.uploads.filter((upload): upload is UploadedFileAttachment => !!upload);
  return client.sendAgentMessage(entry.agentId, agentMessageText(entry.text, entry.spoken), {
    messageId: entry.id,
    ...(entry.activeTurnBehavior ? { activeTurnBehavior: entry.activeTurnBehavior } : {}),
    attachments: [...wire.attachments, ...uploaded],
    attachmentRefs: remapImageRefsToUploadedAttachments(wire.attachmentRefs, {
      uploadedCount: uploaded.length,
      imageCount: wire.images.length,
      attachmentOffset: wire.attachments.length,
    }),
  });
}
