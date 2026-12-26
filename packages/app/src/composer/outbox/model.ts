import { z } from "zod";
import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import {
  AgentActiveTurnBehaviorSchema,
  UploadedFileAttachmentSchema,
  type AgentActiveTurnBehavior,
  type UploadedFileAttachment,
} from "@getpaseo/protocol/messages";
import type { ComposerAttachment, UserComposerAttachment } from "@/attachments/types";
import type { ComposerAttachmentSubmitFormat } from "@/composer/attachments/submit";
import { UserComposerAttachmentSchema } from "@/stores/draft-store/state";

/**
 * One message with photos on the phone's to-send list. It is saved before the first upload and
 * after each one, so a send cut off by a lost connection, or by the app being closed, picks up
 * where it stopped. See docs/send-in-background.md.
 */
export interface OutboxEntry {
  /** The message's id on the wire, the same on every try. */
  id: string;
  serverId: string;
  agentId: string;
  /** The words as typed, before the spoken-input tag. */
  text: string;
  spoken: boolean;
  attachments: UserComposerAttachment[];
  attachmentSubmitFormat: ComposerAttachmentSubmitFormat;
  /** "queue" for a message handed to the host's queue; null leaves it to the host. */
  activeTurnBehavior: AgentActiveTurnBehavior | null;
  /** Photos already on the host, in photo order. Null marks a photo that could not be read. */
  uploads: Array<UploadedFileAttachment | null>;
  /** The message itself went out at least once, so a retry asks the host before sending. */
  sendStarted: boolean;
  /** The end of the agent's history when it was sent; the message can only come after it. */
  since: { epoch: string; seq: number } | null;
  createdAt: number;
  /** Why a send resumed after a restart failed; the chat's composer hands it back. */
  failure: string | null;
}

export const OutboxEntrySchema = z.strictObject({
  id: z.string(),
  serverId: z.string(),
  agentId: z.string(),
  text: z.string(),
  spoken: z.boolean(),
  attachments: z.array(UserComposerAttachmentSchema),
  attachmentSubmitFormat: z.enum(["forge", "legacy-github"]),
  activeTurnBehavior: AgentActiveTurnBehaviorSchema.nullable(),
  uploads: z.array(UploadedFileAttachmentSchema.nullable()),
  sendStarted: z.boolean(),
  since: z.strictObject({ epoch: z.string(), seq: z.number() }).nullable(),
  createdAt: z.number(),
  failure: z.string().nullable(),
}) satisfies z.ZodType<OutboxEntry>;

/**
 * The attachments as the to-send list stores them, or null when one cannot be stored (a
 * workspace attachment such as a browser element), which keeps that send on the old path.
 */
export function toOutboxAttachments(
  attachments: readonly ComposerAttachment[],
): UserComposerAttachment[] | null {
  const stored: UserComposerAttachment[] = [];
  for (const attachment of attachments) {
    // "Send original size" only changes inline pictures; uploads always carry the stored file.
    const candidate =
      attachment.kind === "image" && attachment.metadata.sendOriginal !== undefined
        ? { kind: "image" as const, metadata: withoutSendOriginal(attachment.metadata) }
        : attachment;
    const parsed = UserComposerAttachmentSchema.safeParse(candidate);
    if (!parsed.success) return null;
    stored.push(parsed.data);
  }
  return stored;
}

function withoutSendOriginal<T extends { sendOriginal?: boolean }>(
  metadata: T,
): Omit<T, "sendOriginal"> {
  const { sendOriginal: _sendOriginal, ...rest } = metadata;
  return rest;
}

export function countOutboxPhotos(entry: Pick<OutboxEntry, "attachments">): number {
  return entry.attachments.filter((attachment) => attachment.kind === "image").length;
}

/** "Sending 2 of 4 photos": the photo on its way, counting from 1, and how many there are. */
export function outboxProgress(entry: Pick<OutboxEntry, "attachments" | "uploads">): {
  current: number;
  total: number;
} {
  const total = countOutboxPhotos(entry);
  return { current: Math.min(entry.uploads.length + 1, total), total };
}

/**
 * The connection went away under the send: the app retries once it is back. Anything else (the
 * host refused the file, the file is too large) is a real failure.
 */
export function isTransientSendError(error: unknown): boolean {
  if (error instanceof DaemonConnectionError) return true;
  if (!(error instanceof Error)) return false;
  return TRANSIENT_MESSAGE.test(error.message);
}

const TRANSIENT_MESSAGE =
  /transport (not connected|closed)|connection (aborted|lost|closed|reset)|socket|network request failed|waiting for connection/i;

/** The host stayed away longer than the to-send list waits. */
export class OutboxOfflineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutboxOfflineError";
  }
}
