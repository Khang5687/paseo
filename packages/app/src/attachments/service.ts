import type { UploadedFileAttachment } from "@getpaseo/protocol/messages";
import {
  collectPinnedUploadAttachmentIds,
  collectRetainedAttachmentIds,
  retainAttachmentForGarbageCollection,
} from "@/attachments/gc-retention";
import { getAttachmentStore } from "@/attachments/store";
import { downscaleAttachmentForSend } from "@/attachments/image-codec";
import type { EncodedImage } from "@/attachments/image-codec.types";
import { assertAttachmentsFitMessage } from "@/attachments/message-size";
import type {
  AttachmentMetadata,
  AttachmentWriter,
  FindAttachmentInput,
  OpenAttachmentWriterInput,
  SaveAttachmentInput,
} from "@/attachments/types";
import { fileTooLargeMessage, getFileUploadLimitBytes } from "@/attachments/upload-limit-setting";
import type { FileUploadInput } from "@getpaseo/client/internal/daemon-client";
import { defaultWorkspaceFileCache } from "@/attachments/workspace-file-cache";

const activePersistence = new Set<Promise<AttachmentMetadata>>();
const persistedDuringGarbageCollection = new Set<string>();
let pendingGarbageCollections = 0;
let garbageCollectionTail: Promise<void> = Promise.resolve();
let persistenceBarrier: Promise<void> | null = null;
let releasePersistenceBarrier: (() => void) | null = null;

async function waitForPersistenceBarrier(): Promise<void> {
  const barrier = persistenceBarrier;
  if (!barrier) {
    return;
  }
  await barrier;
  await waitForPersistenceBarrier();
}

async function persistAttachment(input: SaveAttachmentInput): Promise<AttachmentMetadata> {
  await waitForPersistenceBarrier();
  const pending = (async () => {
    const store = await getAttachmentStore();
    const attachment = await store.save(input);
    if (pendingGarbageCollections > 0) {
      persistedDuringGarbageCollection.add(attachment.id);
    }
    return attachment;
  })();
  activePersistence.add(pending);
  try {
    return await pending;
  } finally {
    activePersistence.delete(pending);
  }
}

export async function persistAttachmentFromBlob(input: {
  blob: Blob;
  mimeType?: string;
  fileName?: string | null;
  id?: string;
}): Promise<AttachmentMetadata> {
  return await persistAttachment({
    id: input.id,
    mimeType: input.mimeType,
    fileName: input.fileName,
    source: { kind: "blob", blob: input.blob },
  });
}

export async function persistAttachmentFromDataUrl(input: {
  dataUrl: string;
  mimeType?: string;
  fileName?: string | null;
  id?: string;
}): Promise<AttachmentMetadata> {
  return await persistAttachment({
    id: input.id,
    mimeType: input.mimeType,
    fileName: input.fileName,
    source: { kind: "data_url", dataUrl: input.dataUrl },
  });
}

export async function persistAttachmentFromBytes(input: {
  bytes: Uint8Array;
  mimeType?: string;
  fileName?: string | null;
  id?: string;
}): Promise<AttachmentMetadata> {
  return await persistAttachment({
    id: input.id,
    mimeType: input.mimeType,
    fileName: input.fileName,
    source: { kind: "bytes", bytes: input.bytes },
  });
}

export async function persistAttachmentFromFileUri(input: {
  uri: string;
  mimeType?: string;
  fileName?: string | null;
  id?: string;
}): Promise<AttachmentMetadata> {
  return await persistAttachment({
    id: input.id,
    mimeType: input.mimeType,
    fileName: input.fileName,
    source: { kind: "file_uri", uri: input.uri },
  });
}

export async function withRetainedAttachments<T>(
  attachments: readonly AttachmentMetadata[] | undefined,
  run: () => Promise<T>,
): Promise<T> {
  if (!attachments || attachments.length === 0) {
    return await run();
  }
  const releases = attachments.map((attachment) =>
    retainAttachmentForGarbageCollection(attachment.id),
  );
  try {
    return await run();
  } finally {
    for (const release of releases) {
      release();
    }
  }
}

// Decoding a 12 MP photo holds ~48 MB of pixels; a few at a time keeps a 100-picture send in memory.
const RESIZE_CONCURRENCY = 3;

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await run(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Reads the pictures for the wire, resized to the send size unless a picture is marked
 * `sendOriginal`, and refuses the send with a size error when they cannot fit one message.
 */
export async function encodeAttachmentsForSend(
  attachments: readonly AttachmentMetadata[] | undefined,
): Promise<EncodedImage[] | undefined> {
  if (!attachments || attachments.length === 0) {
    return undefined;
  }

  return await withRetainedAttachments(attachments, async () => {
    const store = await getAttachmentStore();
    const encoded = await mapWithConcurrency(
      attachments,
      RESIZE_CONCURRENCY,
      async (attachment) => {
        try {
          return await downscaleAttachmentForSend({
            attachment,
            readBase64: () => store.encodeBase64({ attachment }),
          });
        } catch (error) {
          console.error("[attachments] Failed to encode attachment for send", {
            id: attachment.id,
            error,
          });
          return null;
        }
      },
    );

    const valid = encoded.filter((entry): entry is EncodedImage => entry !== null);
    assertAttachmentsFitMessage(valid);
    return valid.length > 0 ? valid : undefined;
  });
}

/**
 * Opens a writer for a file that arrives in chunks. Hold `retainAttachmentForGarbageCollection`
 * on `writer.id` until the attachment is referenced, or a collection can drop the partial file.
 */
export async function openAttachmentWriter(
  input: OpenAttachmentWriterInput,
): Promise<AttachmentWriter> {
  const store = await getAttachmentStore();
  return await store.openWriter(input);
}

const DEFAULT_UPLOAD_EXTENSION_BY_MIME: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
};

function resolveUploadedImageFileName(attachment: AttachmentMetadata): string {
  const existing = attachment.fileName?.trim();
  if (existing) {
    return existing;
  }
  const ext = DEFAULT_UPLOAD_EXTENSION_BY_MIME[attachment.mimeType.toLowerCase()] ?? ".img";
  return `${attachment.id}${ext}`;
}

export interface ImageUploadClient {
  uploadFile: (input: FileUploadInput) => Promise<{
    file: UploadedFileAttachment | null;
    error: string | null;
  }>;
}

export interface ImageSendClient extends ImageUploadClient {
  getLastServerInfoMessage: () => { features?: { uploadedImageAttachments?: boolean } } | null;
}

export interface PreparedImagePayload {
  images?: Array<{ data: string; mimeType: string }>;
  attachments?: UploadedFileAttachment[];
}

export async function findExistingAttachment(
  input: FindAttachmentInput,
): Promise<AttachmentMetadata | null> {
  const store = await getAttachmentStore();
  if (!store.find) {
    return null;
  }
  return await store.find(input);
}

export async function readAttachmentBytes(attachment: AttachmentMetadata): Promise<Uint8Array> {
  const store = await getAttachmentStore();
  return await store.readBytes({ attachment });
}

/**
 * Uploads persisted image attachments sequentially via `file.upload.request` so multi-photo
 * batches drain cleanly between files instead of queueing concurrently on mobile sockets.
 * Each uploaded image is marked with `role: "image"` inside `uploaded_file` so capable daemons
 * resolve it into a native vision block + timeline thumbnail.
 */
export async function uploadImageAttachments(input: {
  client: ImageUploadClient;
  images: readonly AttachmentMetadata[] | undefined;
  /** Pictures already on the host, by their id here. They are not sent again; new ones are added. */
  uploads?: Map<string, UploadedFileAttachment>;
}): Promise<UploadedFileAttachment[] | undefined> {
  if (!input.images || input.images.length === 0) {
    return undefined;
  }

  return await withRetainedAttachments(input.images, async () => {
    const uploaded: UploadedFileAttachment[] = [];
    const limitBytes = await getFileUploadLimitBytes();
    for (const attachment of input.images ?? []) {
      const file =
        input.uploads?.get(attachment.id) ??
        (await uploadImageAttachment({
          client: input.client,
          attachment,
          limitBytes,
          readBytes: readAttachmentBytes,
        }));
      if (!file) continue;
      input.uploads?.set(attachment.id, file);
      uploaded.push(file);
    }

    return uploaded.length > 0 ? uploaded : undefined;
  });
}

/**
 * Uploads one persisted picture tagged `role: "image"`. Resolves null for a file that cannot be
 * read: like encodeAttachmentsForSend, the rest of the message still goes.
 */
export async function uploadImageAttachment(input: {
  client: Pick<ImageUploadClient, "uploadFile">;
  attachment: AttachmentMetadata;
  limitBytes: number;
  readBytes: (attachment: AttachmentMetadata) => Promise<Uint8Array>;
}): Promise<UploadedFileAttachment | null> {
  const { attachment } = input;
  const fileName = resolveUploadedImageFileName(attachment);
  let bytes: Uint8Array;
  try {
    bytes = await input.readBytes(attachment);
  } catch (error) {
    console.error("[attachments] Failed to read attachment for upload", {
      id: attachment.id,
      error,
    });
    return null;
  }
  if (bytes.byteLength > input.limitBytes) {
    throw new Error(fileTooLargeMessage(fileName, input.limitBytes));
  }
  const response = await input.client.uploadFile({
    fileName,
    mimeType: attachment.mimeType,
    bytes,
  });
  if (response.error || !response.file) {
    throw new Error(response.error ?? "Upload failed.");
  }
  return { ...response.file, role: "image" };
}

/**
 * Prepares image attachments for agent prompt/create RPCs.
 *
 * Hosts advertising `server_info.features.uploadedImageAttachments` receive sequential
 * `file.upload.request` uploads tagged with `role: "image"`. Older hosts strip `role: "image"`
 * and degrade the upload to plain file-path text, so they keep receiving inline base64 `images`.
 */
export async function prepareImageAttachmentsForSend(input: {
  client: ImageSendClient;
  images: readonly AttachmentMetadata[] | undefined;
  uploads?: Map<string, UploadedFileAttachment>;
}): Promise<PreparedImagePayload> {
  if (!input.images || input.images.length === 0) {
    return {};
  }

  // COMPAT(uploadedImageAttachments): added in v0.18.2, remove gate after 2027-06-01.
  if (input.client.getLastServerInfoMessage()?.features?.uploadedImageAttachments === true) {
    const attachments = await uploadImageAttachments({
      client: input.client,
      images: input.images,
      uploads: input.uploads,
    });
    return attachments ? { attachments } : {};
  }

  const images = await encodeAttachmentsForSend(input.images);
  return images ? { images } : {};
}

export async function resolveAttachmentPreviewUrl(attachment: AttachmentMetadata): Promise<string> {
  const store = await getAttachmentStore();
  return await store.resolvePreviewUrl({ attachment });
}

export async function releaseAttachmentPreviewUrl(input: {
  attachment: AttachmentMetadata;
  url: string;
}): Promise<void> {
  const store = await getAttachmentStore();
  if (!store.releasePreviewUrl) {
    return;
  }
  await store.releasePreviewUrl({ attachment: input.attachment, url: input.url });
}

export async function deleteAttachments(
  attachments: readonly AttachmentMetadata[] | undefined,
): Promise<void> {
  if (!attachments || attachments.length === 0) {
    return;
  }
  const store = await getAttachmentStore();
  await Promise.all(
    attachments.map(async (attachment) => {
      try {
        await store.delete({ attachment });
      } catch (error) {
        console.warn("[attachments] Failed to delete attachment", {
          id: attachment.id,
          error,
        });
      }
    }),
  );
}

export async function garbageCollectAttachments(input: {
  referencedIds: ReadonlySet<string>;
}): Promise<void> {
  pendingGarbageCollections += 1;
  if (!persistenceBarrier) {
    persistenceBarrier = new Promise<void>((resolve) => {
      releasePersistenceBarrier = resolve;
    });
  }

  const previousGarbageCollection = garbageCollectionTail;
  const currentGarbageCollection = (async () => {
    await previousGarbageCollection;
    while (activePersistence.size > 0) {
      await Promise.allSettled(activePersistence);
    }
    const referencedIds = new Set(input.referencedIds);
    for (const id of collectRetainedAttachmentIds()) {
      referencedIds.add(id);
    }
    for (const id of persistedDuringGarbageCollection) {
      referencedIds.add(id);
    }
    for (const id of await collectPinnedUploadAttachmentIds()) {
      referencedIds.add(id);
    }
    for (const id of await defaultWorkspaceFileCache.collectCachedAttachmentIds()) {
      referencedIds.add(id);
    }
    const store = await getAttachmentStore();
    await store.garbageCollect({ referencedIds });
  })();
  garbageCollectionTail = currentGarbageCollection.catch(() => undefined);

  try {
    await currentGarbageCollection;
  } finally {
    pendingGarbageCollections -= 1;
    if (pendingGarbageCollections === 0) {
      persistedDuringGarbageCollection.clear();
      const release = releasePersistenceBarrier;
      releasePersistenceBarrier = null;
      persistenceBarrier = null;
      release?.();
    }
  }
}
