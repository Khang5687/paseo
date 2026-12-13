import type { Logger } from "pino";
import { writeUploadedImage } from "../file-upload/index.js";
import type { AgentMessageQueueStore } from "./agent-messages/index.js";
import type { AgentStorage } from "./agent-storage.js";

/**
 * COMPAT(forkQueueImport): added with the move to upstream's message queue, remove after
 * 2027-06-01.
 *
 * Fork daemons kept each chat's queue on its agent record. This moves every such queue into the
 * message queue store before delivery restores queues, so nothing the owner queued is lost on the
 * switch. A paused fork queue arrives held: it waits for the chat's next prompt or Resume. Images
 * become uploaded files, as they do for any queued message. A record keeps its old queue until all
 * of its messages are in the store, so a failed import retries on the next start; a message already
 * imported comes back as a duplicate, never a second copy.
 */
export async function importForkQueuedMessages(input: {
  storage: Pick<AgentStorage, "listForkQueues" | "dropForkQueue">;
  store: Pick<AgentMessageQueueStore, "enqueue">;
  paseoHome: string;
  logger: Logger;
}): Promise<void> {
  const { storage, store, paseoHome, logger } = input;
  for (const [agentId, queue] of await storage.listForkQueues()) {
    let complete = true;
    for (const message of queue.messages) {
      try {
        const images = await Promise.all(
          message.images.map((image) => writeUploadedImage({ paseoHome, ...image })),
        );
        const result = await store.enqueue({
          id: message.id,
          recipientId: agentId,
          enqueuedAt: message.createdAt,
          text: message.text,
          attachments: [...images, ...message.attachments],
          source: null,
          unarchive: false,
          clearPendingPermissions: false,
          urgency: null,
          held: queue.paused,
        });
        if (result.status === "inserted" || result.status === "duplicate") continue;
        complete = false;
        logger.error(
          { agentId, messageId: message.id, status: result.status },
          "Could not import a queued message from the fork queue",
        );
      } catch (error) {
        complete = false;
        logger.error(
          { err: error, agentId, messageId: message.id },
          "Could not import a queued message from the fork queue",
        );
      }
    }
    if (!complete) continue;
    await storage.dropForkQueue(agentId);
    logger.info(
      { agentId, count: queue.messages.length, held: queue.paused },
      "Imported the fork queue into the message queue",
    );
  }
}
