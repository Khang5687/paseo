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
  isUnknownDeliveryOutcome,
  type DeliveryCheckClient,
  type MessageDelivery,
} from "@/composer/submission/delivery";
import { isTransientSendError, type OutboxEntry } from "./model";
import type { SendPlace } from "./order";

/** The part of a host client a to-send list delivery uses. */
export type OutboxClient = DeliveryCheckClient &
  Pick<ComposerSendClient, "sendAgentMessage"> & {
    uploadFile: (
      input: Parameters<ComposerSendClient["uploadFile"]>[0],
    ) => Promise<{ file: UploadedFileAttachment | null; error: string | null }>;
  };

export interface OutboxDeliveryPorts {
  /** Resolves with a client once the host is connected, or with null once he took it back. */
  waitForClient: () => Promise<OutboxClient | null>;
  place: Pick<SendPlace, "setLeft"> & {
    /** Resolves with true at its turn in the chat, or with false when the host went away first. */
    myTurn: () => Promise<boolean>;
  };
  /** Runs right before the message goes, on every try. */
  beforeSend?: (entry: OutboxEntry) => Promise<void>;
  readBytes: (image: AttachmentMetadata) => Promise<Uint8Array>;
  uploadLimitBytes: () => Promise<number>;
  /** Saves the entry's progress so a restart resumes it. */
  save: (entry: OutboxEntry) => void;
}

/** Where a message of the to-send list ended; `cancelled`: he took it back before it left. */
export type OutboxDelivery = Exclude<MessageDelivery, "missing"> | "cancelled";

// A host that keeps dropping the connection in the middle of the send is not going to take it.
const MAX_ATTEMPTS = 20;

/**
 * Uploads the entry's photos and sends the message, however long the host is away, and behind the
 * chat's earlier messages. It picks up after a lost connection: photos already on the host are
 * not uploaded again, and once the message went out the host is asked whether it took it before
 * it is sent again. Resolves when the host ran it (`delivered`) or queued it, or when he took it
 * back; throws a real failure.
 */
export async function deliverOutboxEntry(
  initial: OutboxEntry,
  ports: OutboxDeliveryPorts,
): Promise<OutboxDelivery> {
  let entry = initial;
  // Progress made before a drop is kept for the next try, not only saved for a restart.
  const save = (next: OutboxEntry) => {
    entry = next;
    ports.save(next);
  };
  let lastError: unknown = null;
  let attempt = 0;
  while (attempt < MAX_ATTEMPTS) {
    const client = await ports.waitForClient();
    if (!client) return "cancelled";
    if (!(await ports.place.myTurn())) continue;
    attempt += 1;
    const mayHaveArrived = entry.sendStarted;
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
      await ports.beforeSend?.(entry);
      if (!entry.sendStarted) save({ ...entry, sendStarted: true });
      const answer = sendOutboxMessage(client, entry);
      ports.place.setLeft(true);
      return isQueuedDeliveryResult(await answer) ? "queued" : "delivered";
    } catch (error) {
      ports.place.setLeft(false);
      if (!isTransientSendError(error)) throw error;
      // It never left the device, so he can still take it back.
      if (!mayHaveArrived && entry.sendStarted && !isUnknownDeliveryOutcome(error)) {
        save({ ...entry, sendStarted: false });
      }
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
