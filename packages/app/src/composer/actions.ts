import type { SelectedFile } from "@/attachments/selected-file";
import {
  type ImageSendClient,
  type ImageUploadClient,
  prepareImageAttachmentsForSend,
  withRetainedAttachments,
} from "@/attachments/service";
import { fileTooLargeMessage, getFileUploadLimitBytes } from "@/attachments/upload-limit-setting";
import type { AgentProvider, ProviderOptions } from "@getpaseo/protocol/agent-types";
import { appendTodoRunResults, type TodoRunMessage } from "@getpaseo/protocol/owner-todo-commands";
import { optimisticEnqueueAgentMessage } from "@/agent-queue";
import { agentMessageText } from "@/composer/spoken-text";
import type { SyncClient } from "@/sync";
import type {
  ActiveTurnBehavior,
  AgentActiveTurnBehavior,
  AgentAttachment,
  AgentSnapshotPayload,
  ForgeSearchItem,
  UploadedFileAttachment,
} from "@getpaseo/protocol/messages";
import {
  AgentProviderSwitchError,
  type FileUploadInput,
} from "@getpaseo/client/internal/daemon-client";
import type { StagedProviderSwitch } from "@/composer/provider-switch";
import type {
  AttachmentMetadata,
  ComposerAttachment,
  UserComposerAttachment,
} from "@/attachments/types";
import { isWorkspaceAttachment } from "@/attachments/workspace-attachment-utils";
import { forgeItemKey } from "@/composer/attachments/forge-item-key";
import {
  splitComposerAttachmentsForSubmit,
  type ComposerAttachmentSubmitFormat,
} from "@/composer/attachments/submit";
import {
  createPendingProviderSwitchItem,
  createUserMessage,
  generateMessageId,
  toDaemonUploadedImageAttachments,
  type ProviderSwitchItem,
  type UserMessageItem,
} from "@/types/stream";
import type { MessageSubmissionRejectionOutcome } from "@/composer/submission/model";
import { isQueuedDeliveryResult, type MessageDelivery } from "@/composer/submission/delivery";
import { sendAndConfirm } from "@/composer/submission/send-and-confirm";
import type { PickedImageAttachmentInput } from "@/hooks/image-attachment-picker";
import { remapImageRefsToUploadedAttachments } from "@/composer/attachments/inline-refs";
import { toOutboxAttachments, type OutboxEntry } from "@/composer/outbox/model";

export interface AttachmentPersister {
  persistFromBlob: (input: {
    blob: Blob;
    mimeType: string;
    fileName: string | null;
  }) => Promise<AttachmentMetadata>;
  persistFromFileUri: (input: {
    uri: string;
    mimeType: string;
    fileName: string | null;
  }) => Promise<AttachmentMetadata>;
  persistFromDataUrl: (input: {
    dataUrl: string;
    mimeType: string;
    fileName: string | null;
  }) => Promise<AttachmentMetadata>;
  deleteAttachments: (metadata: AttachmentMetadata[]) => Promise<void> | void;
}

export interface ComposerSendClient extends ImageSendClient {
  sendAgentMessage: (
    agentId: string,
    text: string,
    options: {
      messageId: string;
      activeTurnBehavior?: AgentActiveTurnBehavior;
      images?: Array<{ data: string; mimeType: string }>;
      attachments: ReturnType<typeof splitComposerAttachmentsForSubmit>["attachments"];
      attachmentRefs?: ReturnType<typeof splitComposerAttachmentsForSubmit>["attachmentRefs"];
    },
  ) => Promise<unknown>;
  switchAgentProvider?: (
    agentId: string,
    options: {
      provider: AgentProvider;
      model?: string | null;
      modeId?: string | null;
      thinkingOptionId?: string | null;
      providerOptions?: ProviderOptions;
      text: string;
      messageId: string;
      images?: Array<{ data: string; mimeType: string }>;
      attachments?: ReturnType<typeof splitComposerAttachmentsForSubmit>["attachments"];
      activeTurnBehavior?: "queue";
    },
  ) => Promise<{ agent?: AgentSnapshotPayload }>;
  sync?: SyncClient["sync"];
}

export interface ComposerCancelClient {
  cancelAgent: (agentId: string) => Promise<void> | void;
}

export interface MessageSubmissionWriter {
  begin: (
    agentId: string,
    message: UserMessageItem,
    options?: { providerSwitch?: ProviderSwitchItem },
  ) => void;
  accept: (agentId: string, clientMessageId: string) => void;
  reject: (agentId: string, clientMessageId: string) => MessageSubmissionRejectionOutcome;
}

export async function pickAndPersistImages(input: {
  pickImages: () => Promise<PickedImageAttachmentInput[] | null>;
  persister: Pick<
    AttachmentPersister,
    "persistFromBlob" | "persistFromFileUri" | "persistFromDataUrl"
  >;
}): Promise<AttachmentMetadata[]> {
  const result = await input.pickImages();
  if (!result?.length) return [];
  return await Promise.all(
    result.map(async (picked) => {
      const fileName = picked.fileName ?? null;
      const mimeType = picked.mimeType;
      if (picked.source.kind === "blob") {
        return await input.persister.persistFromBlob({
          blob: picked.source.blob,
          mimeType,
          fileName,
        });
      }
      if (picked.source.kind === "data_url") {
        return await input.persister.persistFromDataUrl({
          dataUrl: picked.source.dataUrl,
          mimeType,
          fileName,
        });
      }
      return await input.persister.persistFromFileUri({
        uri: picked.source.uri,
        mimeType,
        fileName,
      });
    }),
  );
}

export async function uploadFileAttachments(input: {
  client: ImageUploadClient;
  files: SelectedFile[];
}): Promise<Extract<ComposerAttachment, { kind: "file" }>[]> {
  const result: Extract<ComposerAttachment, { kind: "file" }>[] = [];
  const prepared: FileUploadInput[] = [];
  const limitBytes = await getFileUploadLimitBytes();

  for (const file of input.files) {
    const source = await file.openSource();
    if (source.size > limitBytes) {
      throw new Error(fileTooLargeMessage(file.fileName, limitBytes));
    }
    prepared.push({ fileName: file.fileName, mimeType: file.mimeType, source });
  }

  for (const file of prepared) {
    const response = await input.client.uploadFile(file);
    if (response.error || !response.file) {
      throw new Error(response.error ?? "Upload failed.");
    }
    result.push({ kind: "file", attachment: response.file });
  }

  return result;
}

export function removeComposerAttachmentAtIndex<T extends ComposerAttachment>(input: {
  attachments: T[];
  index: number;
  deleteAttachments: AttachmentPersister["deleteAttachments"];
}): T[] {
  const removed = input.attachments[input.index];
  if (removed?.kind === "image") {
    void input.deleteAttachments([removed.metadata]);
  }
  return input.attachments.filter((_, i) => i !== input.index);
}

/**
 * Puts an edited photo in the place of the draft photo it was made from, and its close-ups at the
 * end. Nothing else moves, so the inline `Image #n` tokens, which count attachments by position,
 * keep pointing at the same pictures.
 */
export interface ReplaceComposerImageInput {
  attachments: UserComposerAttachment[];
  originalId: string;
  edited: AttachmentMetadata;
  closeUps: AttachmentMetadata[];
}

export function replaceComposerImage(input: ReplaceComposerImageInput): UserComposerAttachment[] {
  const index = input.attachments.findIndex(
    (attachment) => attachment.kind === "image" && attachment.metadata.id === input.originalId,
  );
  // The photo left the draft while it was being edited: nothing to put back.
  if (index < 0) return input.attachments;
  const replaced = input.attachments.slice();
  replaced[index] = { kind: "image", metadata: input.edited };
  for (const metadata of input.closeUps) replaced.push({ kind: "image", metadata });
  return replaced;
}

/**
 * Adds a picture marked outside the composer (an agent's picture, the board's pad) to the end of
 * the draft, its close-ups after it. Returns the list and where the photo landed.
 */
export function appendMarkedPhoto(input: {
  attachments: readonly UserComposerAttachment[];
  photo: AttachmentMetadata;
  closeUps: readonly AttachmentMetadata[];
}): { attachments: UserComposerAttachment[]; photoIndex: number } {
  const added: UserComposerAttachment[] = [input.photo, ...input.closeUps].map((metadata) => ({
    kind: "image",
    metadata,
  }));
  return {
    attachments: [...input.attachments, ...added],
    photoIndex: input.attachments.length,
  };
}

/**
 * Adds a photo's numbered note list to the draft on a new paragraph. With `heading` (the photo's
 * name, when the draft has several) the list says which photo its numbers belong to.
 */
export interface NoteListBlock {
  list: string;
  heading: string | null;
}

export function appendNoteList(draft: string, input: NoteListBlock): string {
  if (!input.list) return draft;
  const block = input.heading ? `${input.heading}\n${input.list}` : input.list;
  const body = draft.trimEnd();
  return body ? `${body}\n\n${block}` : block;
}

export interface CancelComposerAgentInput {
  client: ComposerCancelClient | null;
  agentId: string;
  isAgentRunning: boolean;
  isConnected: boolean;
}

export function cancelComposerAgent(input: CancelComposerAgentInput): Promise<void> | null {
  if (!input.isAgentRunning) return null;
  if (!input.isConnected || !input.client) return null;
  try {
    return Promise.resolve(input.client.cancelAgent(input.agentId));
  } catch (error) {
    return Promise.reject(error);
  }
}

export interface DispatchComposerAgentMessageInput {
  client: ComposerSendClient;
  agentId: string;
  text: string;
  /** Some of the text came from the message box mic: the agent gets it in the spoken-input tag. */
  spoken?: boolean;
  attachments: ComposerAttachment[];
  attachmentSubmitFormat?: ComposerAttachmentSubmitFormat;
  uploadImages?: (images: AttachmentMetadata[]) => Promise<UploadedFileAttachment[] | undefined>;
  submission: MessageSubmissionWriter;
  activeTurnBehavior?: ActiveTurnBehavior;
  currentProvider?: AgentProvider | null;
  currentModel?: string | null;
  stagedProviderSwitch?: StagedProviderSwitch | null;
  waitForAgentArchiveSettled?: () => Promise<void>;
  onProviderSwitchCommitted?: (agent: AgentSnapshotPayload | undefined) => void | Promise<void>;
  onProviderSwitchQueued?: () => void;
  /**
   * Asks the host, once it is back, whether it took a message whose send lost its answer. Without
   * it such a send fails like any other.
   */
  checkDelivery?: (clientMessageId: string) => Promise<MessageDelivery>;
  /** The client to send such a message again with, once the host answered it does not have it. */
  resendClient?: () => ComposerSendClient | null;
  /** Sends a message with photos through the phone's to-send list. Without it: inline, once. */
  outbox?: ComposerOutbox;
  /**
   * The runs that wait on the chat. The host adds them to the message, so one with no words of its
   * own shows them from the start instead of an empty bubble.
   */
  runResults?: readonly TodoRunMessage[];
}

/** The phone's to-send list as a send sees it (composer/outbox, docs/send-in-background.md). */
export interface ComposerOutbox {
  serverId: string;
  /** The end of the agent's history the app has now; the message can only come after it. */
  since: OutboxEntry["since"];
  send: (entry: OutboxEntry) => Promise<Exclude<MessageDelivery, "missing">>;
}

/**
 * The to-send list entry for a send, or null when the send stays on the old path: no list, no
 * photo to upload, a host that takes pictures only inline, an upload override (voice), a staged
 * provider switch, or an attachment the list cannot store.
 */
function buildOutboxEntry(
  input: Pick<
    DispatchComposerAgentMessageInput,
    | "outbox"
    | "client"
    | "uploadImages"
    | "stagedProviderSwitch"
    | "agentId"
    | "spoken"
    | "attachments"
    | "attachmentSubmitFormat"
  >,
  message: { id: string; text: string; activeTurnBehavior: OutboxEntry["activeTurnBehavior"] },
): OutboxEntry | null {
  const { outbox } = input;
  if (!outbox || input.uploadImages || input.stagedProviderSwitch) return null;
  if (!input.attachments.some((attachment) => attachment.kind === "image")) return null;
  // COMPAT(uploadedImageAttachments): added in v0.18.2, remove gate after 2027-06-01.
  if (input.client.getLastServerInfoMessage()?.features?.uploadedImageAttachments !== true) {
    return null;
  }
  const attachments = toOutboxAttachments(input.attachments);
  if (!attachments) return null;
  return {
    id: message.id,
    serverId: outbox.serverId,
    agentId: input.agentId,
    text: message.text,
    spoken: input.spoken === true,
    attachments,
    attachmentSubmitFormat: input.attachmentSubmitFormat ?? "forge",
    activeTurnBehavior: message.activeTurnBehavior,
    uploads: [],
    sendStarted: false,
    since: outbox.since,
    createdAt: Date.now(),
    failure: null,
  };
}

function buildPendingProviderSwitch(
  input: DispatchComposerAgentMessageInput,
  clientMessageId: string,
  timestamp: Date,
): ProviderSwitchItem | undefined {
  if (
    !input.stagedProviderSwitch ||
    !input.client.switchAgentProvider ||
    !input.currentProvider ||
    input.stagedProviderSwitch.provider === input.currentProvider
  ) {
    return undefined;
  }
  return createPendingProviderSwitchItem({
    clientMessageId,
    fromProvider: input.currentProvider,
    toProvider: input.stagedProviderSwitch.provider,
    fromModel: input.currentModel ?? null,
    toModel: input.stagedProviderSwitch.model,
    timestamp,
  });
}

// oxlint-disable-next-line complexity
export async function dispatchComposerAgentMessage(
  input: DispatchComposerAgentMessageInput,
): Promise<void> {
  const wirePayload = splitComposerAttachmentsForSubmit(input.attachments, {
    format: input.attachmentSubmitFormat,
  });
  const clientMessageId = generateMessageId();
  const timestamp = new Date();
  const text = agentMessageText(input.text, input.spoken);
  const sent = separateUploadedImages(wirePayload.attachments);
  const userMessage = createUserMessage({
    clientMessageId,
    text: text || appendTodoRunResults("", input.runResults ?? []),
    timestamp,
    images: [...wirePayload.images, ...sent.images],
    attachments: sent.attachments,
  });
  const pendingProviderSwitch = buildPendingProviderSwitch(input, clientMessageId, timestamp);
  input.submission.begin(
    input.agentId,
    userMessage,
    pendingProviderSwitch ? { providerSwitch: pendingProviderSwitch } : undefined,
  );
  try {
    await input.waitForAgentArchiveSettled?.();
    const outboxEntry = buildOutboxEntry(input, {
      id: clientMessageId,
      text: input.text,
      activeTurnBehavior: input.activeTurnBehavior ?? null,
    });
    if (outboxEntry && input.outbox) {
      const delivery = await input.outbox.send(outboxEntry);
      if (delivery === "queued") {
        input.submission.reject(input.agentId, clientMessageId);
        return;
      }
      input.submission.accept(input.agentId, clientMessageId);
      return;
    }
    const imagePayload = await prepareImagePayload(input, wirePayload.images);
    if (input.stagedProviderSwitch && input.client.switchAgentProvider) {
      const result = await input.client.switchAgentProvider(input.agentId, {
        provider: input.stagedProviderSwitch.provider,
        model: input.stagedProviderSwitch.model,
        modeId: input.stagedProviderSwitch.modeId,
        thinkingOptionId: input.stagedProviderSwitch.thinkingOptionId,
        providerOptions: input.stagedProviderSwitch.providerOptions,
        text,
        messageId: clientMessageId,
        ...(imagePayload.images ? { images: imagePayload.images } : {}),
        attachments: [...wirePayload.attachments, ...(imagePayload.attachments ?? [])],
      });
      if (isQueuedDeliveryResult(result)) {
        input.submission.reject(input.agentId, clientMessageId);
        input.onProviderSwitchQueued?.();
        return;
      }
      input.submission.accept(input.agentId, clientMessageId);
      await input.onProviderSwitchCommitted?.(result.agent);
      return;
    }
    const delivery = await sendAndConfirm({
      agentId: input.agentId,
      clientMessageId,
      text,
      attachments: input.attachments,
      client: input.client,
      checkDelivery: input.checkDelivery,
      resendClient: input.resendClient,
      send: (client) =>
        client.sendAgentMessage(input.agentId, text, {
          messageId: clientMessageId,
          ...(input.activeTurnBehavior ? { activeTurnBehavior: input.activeTurnBehavior } : {}),
          ...(imagePayload.images ? { images: imagePayload.images } : {}),
          attachments: [...wirePayload.attachments, ...(imagePayload.attachments ?? [])],
          attachmentRefs: remapImageRefsToUploadedAttachments(wirePayload.attachmentRefs, {
            uploadedCount: imagePayload.attachments?.length ?? 0,
            imageCount: wirePayload.images.length,
            attachmentOffset: wirePayload.attachments.length,
          }),
        }),
    });
    if (delivery === "queued") {
      input.submission.reject(input.agentId, clientMessageId);
      return;
    }
    input.submission.accept(input.agentId, clientMessageId);
  } catch (error) {
    input.submission.reject(input.agentId, clientMessageId);
    if (error instanceof AgentProviderSwitchError && error.agent) {
      await input.onProviderSwitchCommitted?.(error.agent);
    }
    throw error;
  }
}

async function prepareImagePayload(
  input: Pick<DispatchComposerAgentMessageInput, "client" | "uploadImages">,
  images: AttachmentMetadata[],
) {
  return await withRetainedAttachments(images, async () => {
    if (input.uploadImages) return { attachments: await input.uploadImages(images) };
    return await prepareImageAttachmentsForSend({ client: input.client, images });
  });
}

/** Images the host already holds render as images, the way its timeline echo does. */
function separateUploadedImages(attachments: AgentAttachment[]) {
  const uploads: UploadedFileAttachment[] = [];
  const rest: AgentAttachment[] = [];
  for (const attachment of attachments) {
    if (attachment.type === "uploaded_file" && attachment.role === "image") {
      uploads.push(attachment);
    } else {
      rest.push(attachment);
    }
  }
  const images = toDaemonUploadedImageAttachments(
    uploads.map(({ id, fileName, mimeType, size, path }) => ({
      id,
      fileName,
      mimeType,
      size,
      path,
    })),
  );
  return { images: images ?? [], attachments: rest };
}

function buildOptimisticQueueItem(input: {
  messageId: string;
  text: string;
  wirePayload: ReturnType<typeof splitComposerAttachmentsForSubmit>;
  stagedProviderSwitch: StagedProviderSwitch | null | undefined;
  canSwitchProvider: boolean;
}) {
  const attachments: AgentAttachment[] = [
    ...input.wirePayload.attachments,
    ...input.wirePayload.images.map(
      (image): UploadedFileAttachment => ({
        type: "uploaded_file",
        id: image.id,
        fileName: image.fileName ?? "image",
        mimeType: image.mimeType,
        size: 0,
        path: "",
        role: "image",
      }),
    ),
  ];
  const sw = input.canSwitchProvider ? input.stagedProviderSwitch : null;
  const providerSwitch = sw
    ? {
        provider: sw.provider,
        ...(sw.model !== null ? { model: sw.model } : {}),
        ...(sw.modeId !== null ? { modeId: sw.modeId } : {}),
        ...(sw.thinkingOptionId !== null ? { thinkingOptionId: sw.thinkingOptionId } : {}),
        ...(sw.providerOptions ? { providerOptions: sw.providerOptions } : {}),
      }
    : undefined;
  return {
    id: input.messageId,
    enqueuedAt: new Date().toISOString(),
    text: input.text,
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(providerSwitch ? { providerSwitch } : {}),
    sender: { kind: "user" as const },
    held: false,
    state: "queued" as const,
  };
}

/**
 * Hands a message to the host's queue. The timeline gets no row until the host dispatches it;
 * until then the queue track shows it optimistically while the send is in flight. A staged
 * provider switch goes with the message: the host switches when the message's turn comes.
 *
 * `activeTurnBehavior` is what the host does with the message once nothing keeps it waiting. It
 * matters while the agent compacts: a steer still steers the answer the compaction interrupted.
 */
export async function enqueueComposerAgentMessage(
  input: Omit<
    DispatchComposerAgentMessageInput,
    "submission" | "activeTurnBehavior" | "onProviderSwitchCommitted"
  > & {
    activeTurnBehavior?: DispatchComposerAgentMessageInput["activeTurnBehavior"];
    onProviderSwitchQueued?: () => void;
  },
): Promise<void> {
  const activeTurnBehavior: AgentActiveTurnBehavior = input.activeTurnBehavior ?? "queue";
  const trimmed = input.text.trim();
  const text = agentMessageText(trimmed, input.spoken);
  const shownText = text || appendTodoRunResults("", input.runResults ?? []);
  if (!shownText && input.attachments.length === 0) return;
  const wirePayload = splitComposerAttachmentsForSubmit(input.attachments, {
    format: input.attachmentSubmitFormat,
  });
  const messageId = generateMessageId();
  const optimistic = input.client.sync
    ? optimisticEnqueueAgentMessage(
        { sync: input.client.sync },
        input.agentId,
        buildOptimisticQueueItem({
          messageId,
          text: shownText,
          wirePayload,
          stagedProviderSwitch: input.stagedProviderSwitch,
          canSwitchProvider: Boolean(input.client.switchAgentProvider),
        }),
      )
    : null;
  try {
    await input.waitForAgentArchiveSettled?.();
    const outboxEntry = buildOutboxEntry(input, {
      id: messageId,
      text: trimmed,
      activeTurnBehavior,
    });
    if (outboxEntry && input.outbox) {
      await input.outbox.send(outboxEntry);
      optimistic?.commit();
      return;
    }
    const imagePayload = await prepareImagePayload(input, wirePayload.images);
    const queued = {
      messageId,
      activeTurnBehavior,
      ...(imagePayload.images ? { images: imagePayload.images } : {}),
      attachments: [...wirePayload.attachments, ...(imagePayload.attachments ?? [])],
    };
    if (input.stagedProviderSwitch && input.client.switchAgentProvider) {
      await input.client.switchAgentProvider(input.agentId, {
        ...input.stagedProviderSwitch,
        ...queued,
        activeTurnBehavior: "queue",
        text,
      });
      optimistic?.commit();
      input.onProviderSwitchQueued?.();
      return;
    }
    await sendAndConfirm({
      agentId: input.agentId,
      clientMessageId: messageId,
      text,
      attachments: input.attachments,
      client: input.client,
      checkDelivery: input.checkDelivery,
      resendClient: input.resendClient,
      send: (client) =>
        client.sendAgentMessage(input.agentId, text, {
          ...queued,
          attachmentRefs: remapImageRefsToUploadedAttachments(wirePayload.attachmentRefs, {
            uploadedCount: imagePayload.attachments?.length ?? 0,
            imageCount: wirePayload.images.length,
            attachmentOffset: wirePayload.attachments.length,
          }),
        }),
    });
    optimistic?.commit();
  } catch (error) {
    optimistic?.rollback();
    throw error;
  }
}

export interface OpenComposerAttachmentInput {
  attachment: ComposerAttachment;
  openImage: (metadata: AttachmentMetadata) => void;
  openWorkspaceAttachment: (input: { attachment: ComposerAttachment }) => boolean;
  openExternalUrl: (url: string) => void;
}

export function openComposerAttachment(input: OpenComposerAttachmentInput): void {
  if (input.attachment.kind === "image") {
    input.openImage(input.attachment.metadata);
    return;
  }
  if (input.attachment.kind === "file" || input.attachment.kind === "workspace_file") {
    return;
  }
  if (input.attachment.kind === "agent_attachment") {
    // An uploaded image opens through its pill, which holds the downloaded copy.
    if ("url" in input.attachment.attachment) {
      input.openExternalUrl(input.attachment.attachment.url);
    }
    return;
  }
  if (isWorkspaceAttachment(input.attachment)) {
    input.openWorkspaceAttachment({ attachment: input.attachment });
    return;
  }
  input.openExternalUrl(input.attachment.item.url);
}

export function buildForgeAttachment(item: ForgeSearchItem): UserComposerAttachment {
  return item.kind === "change_request"
    ? { kind: "forge_change_request", item }
    : { kind: "forge_issue", item };
}

export function toggleForgeAttachment(
  current: UserComposerAttachment[],
  item: ForgeSearchItem,
): UserComposerAttachment[] {
  const matches = (attachment: UserComposerAttachment) => isSameForgeItem(attachment, item);
  if (current.some(matches)) {
    return current.filter((attachment) => !matches(attachment));
  }
  return [...current, buildForgeAttachment(item)];
}

interface ToggleForgeAttachmentFromPickerInput {
  current: UserComposerAttachment[];
  item: ForgeSearchItem;
  markForgeAttachmentRemoved: (attachment: UserComposerAttachment) => void;
}

export function toggleForgeAttachmentFromPicker({
  current,
  item,
  markForgeAttachmentRemoved,
}: ToggleForgeAttachmentFromPickerInput): UserComposerAttachment[] {
  const existingAttachment = current.find((attachment) => isSameForgeItem(attachment, item));
  if (existingAttachment) {
    markForgeAttachmentRemoved(existingAttachment);
  }
  return toggleForgeAttachment(current, item);
}

export function findForgeItemByOption(
  items: readonly ForgeSearchItem[],
  optionId: string,
): ForgeSearchItem | undefined {
  return items.find((candidate) => `${candidate.kind}:${candidate.number}` === optionId);
}

export function isAttachmentSelectedForForgeItem(
  current: readonly ComposerAttachment[],
  item: ForgeSearchItem,
): boolean {
  return current.some((attachment) => isSameForgeItem(attachment, item));
}

function isSameForgeItem(attachment: ComposerAttachment, item: ForgeSearchItem): boolean {
  return forgeItemKey(attachment) === `${item.kind}:${item.number}`;
}
