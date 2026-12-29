import type { SelectedFile } from "@/attachments/selected-file";
import {
  type ImageSendClient,
  type ImageUploadClient,
  prepareImageAttachmentsForSend,
  withRetainedAttachments,
} from "@/attachments/service";
import { fileTooLargeMessage, getFileUploadLimitBytes } from "@/attachments/upload-limit-setting";
import type { AgentProvider } from "@getpaseo/protocol/agent-types";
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
  InlineAttachmentRef,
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
import { sendAndConfirm, type ConfirmedDelivery } from "@/composer/submission/send-and-confirm";
import type { PickedImageAttachmentInput } from "@/hooks/image-attachment-picker";
import { remapImageRefsToUploadedAttachments } from "@/composer/attachments/inline-refs";
import {
  toOutboxAttachments,
  type OutboxEntry,
  type OutboxSendResult,
} from "@/composer/outbox/model";
import { i18n } from "@/i18n/i18next";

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

interface ComposerMessagePayload {
  messageId: string;
  images?: Array<{ data: string; mimeType: string }>;
  attachments: ReturnType<typeof splitComposerAttachmentsForSubmit>["attachments"];
  attachmentRefs?: InlineAttachmentRef[];
}

export interface ComposerSendClient extends ImageSendClient {
  getLastServerInfoMessage: () => {
    features?: { uploadedImageAttachments?: boolean; imperativeProviderSwitch?: boolean };
  } | null;
  sendAgentMessage: (
    agentId: string,
    text: string,
    options: ComposerMessagePayload & {
      activeTurnBehavior?: AgentActiveTurnBehavior;
      providerSwitch?: StagedProviderSwitch;
    },
  ) => Promise<unknown>;
  switchAgentProvider: (
    agentId: string,
    target: StagedProviderSwitch,
  ) => Promise<{ agent: AgentSnapshotPayload }>;
  // COMPAT(legacyCompoundProviderSwitch): added in v0.23.0, remove after 2027-06-27.
  switchAgentProviderAndSendLegacy: (
    agentId: string,
    options: StagedProviderSwitch & ComposerMessagePayload & { text: string },
  ) => Promise<{ agent?: AgentSnapshotPayload; deliveryStatus?: "queued" }>;
  listAgentQueue: (agentId: string) => Promise<{ items: readonly unknown[] }>;
  sync?: SyncClient["sync"];
}

export interface ComposerCancelClient {
  cancelAgent: (agentId: string) => Promise<void> | void;
}

export interface SubmissionOptions {
  providerSwitch?: ProviderSwitchItem;
  /** The message waits on this device for its host, so it starts nothing there yet. */
  waitsForHost?: boolean;
}

export interface MessageSubmissionWriter {
  begin: (agentId: string, message: UserMessageItem, options?: SubmissionOptions) => void;
  /** New words for a message that is not at the host yet. */
  changeText: (agentId: string, clientMessageId: string, text: string) => void;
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
  /** Null while the app has no connection to the host; only the to-send list can wait for one. */
  client: ComposerSendClient | null;
  agentId: string;
  /** The message's id, for a sender that has to find it in the chat again. */
  messageId?: string;
  text: string;
  /** See `MessagePayload`: `text` shows at once, and this goes to the host. */
  finalText?: Promise<string>;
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
  /** The device's to-send list, which waits for a host that is away. Without it: once, now. */
  outbox?: ComposerOutbox;
  /** The ❓ questions this message answers. */
  questionIds?: string[];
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
  /** See `MessagePayload` for `finalText`. */
  send: (entry: OutboxEntry, finalText?: Promise<string>) => Promise<OutboxSendResult>;
  /** A message the list cannot store waits here for the ones before it. */
  whenEarlierSendsEnd: () => Promise<boolean>;
}

/** `waiting`: the to-send list has it: it goes out once the host is back, or back to the box. */
export type ComposerSendOutcome = "sent" | "waiting";

/**
 * The to-send list entry for a send, or null when the send stays on the old path: no list, a host
 * that takes pictures only inline, an upload override (voice), a staged provider switch, or an
 * attachment the list cannot store.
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
    | "questionIds"
  >,
  message: Pick<OutboxEntry, "id" | "text" | "activeTurnBehavior"> & { shownText: string },
): OutboxEntry | null {
  const { outbox } = input;
  if (!outbox || input.uploadImages || input.stagedProviderSwitch) return null;
  // COMPAT(uploadedImageAttachments): added in v0.18.2, remove gate after 2027-06-01.
  const host = input.client?.getLastServerInfoMessage();
  const hasPhotos = input.attachments.some((attachment) => attachment.kind === "image");
  if (hasPhotos && host && host.features?.uploadedImageAttachments !== true) return null;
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
    ...(input.questionIds ? { questionIds: input.questionIds } : {}),
    // Run results sent with no words of his own.
    ...(message.text ? {} : { shownText: message.shownText }),
  };
}

/** The message as its chat shows it from the moment it is sent. */
export function createSentUserMessage(input: {
  clientMessageId: string;
  text: string;
  attachments: ComposerAttachment[];
  attachmentSubmitFormat?: ComposerAttachmentSubmitFormat;
  timestamp: Date;
}): UserMessageItem {
  const wire = splitComposerAttachmentsForSubmit(input.attachments, {
    format: input.attachmentSubmitFormat,
  });
  const sent = separateUploadedImages(wire.attachments);
  return createUserMessage({
    clientMessageId: input.clientMessageId,
    text: input.text,
    timestamp: input.timestamp,
    images: [...wire.images, ...sent.images],
    attachments: sent.attachments,
  });
}

function buildPendingProviderSwitch(
  input: DispatchComposerAgentMessageInput,
  clientMessageId: string,
  timestamp: Date,
): ProviderSwitchItem | undefined {
  if (
    !input.stagedProviderSwitch ||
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

/** A message whose words and files are ready for the host. */
interface ReadyMessage {
  client: ComposerSendClient;
  text: string;
  payload: ComposerMessagePayload;
}

function sendToHost(
  input: DispatchComposerAgentMessageInput,
  { client, text, payload }: ReadyMessage,
): Promise<ConfirmedDelivery> {
  return sendAndConfirm({
    agentId: input.agentId,
    clientMessageId: payload.messageId,
    text,
    attachments: input.attachments,
    client,
    checkDelivery: input.checkDelivery,
    resendClient: input.resendClient,
    send: (sendClient) =>
      sendClient.sendAgentMessage(input.agentId, text, {
        ...payload,
        ...(input.activeTurnBehavior ? { activeTurnBehavior: input.activeTurnBehavior } : {}),
      }),
  });
}

/**
 * Moves an idle chat to the staged provider and sends the message there. The switch settles before
 * the message goes out, so a failed send leaves the chat on the new provider.
 */
async function switchProviderAndSend(
  input: DispatchComposerAgentMessageInput,
  stagedProviderSwitch: StagedProviderSwitch,
  ready: ReadyMessage,
): Promise<ConfirmedDelivery> {
  const { agentId } = input;
  const { client, text, payload: message } = ready;
  // COMPAT(legacyCompoundProviderSwitch): added in v0.23.0, remove after 2027-06-27 once daemon
  // floor >= v0.23.0. Older hosts only switch together with a prompt.
  if (client.getLastServerInfoMessage()?.features?.imperativeProviderSwitch !== true) {
    const result = await client.switchAgentProviderAndSendLegacy(agentId, {
      ...stagedProviderSwitch,
      ...message,
      text,
    });
    return await settleSentProviderSwitch(input, result, result.agent);
  }
  // Messages already waiting were written for the current provider, so the switch goes behind them.
  const { items } = await client.listAgentQueue(agentId);
  if (items.length > 0) {
    const result = await client.sendAgentMessage(agentId, text, {
      ...message,
      activeTurnBehavior: "queue",
      providerSwitch: stagedProviderSwitch,
    });
    return await settleSentProviderSwitch(input, result);
  }
  const { agent } = await client.switchAgentProvider(agentId, stagedProviderSwitch);
  await input.onProviderSwitchCommitted?.(agent);
  return await sendToHost(input, ready);
}

/** Reports what the host did with a switch that travelled with its message. */
async function settleSentProviderSwitch(
  input: DispatchComposerAgentMessageInput,
  result: unknown,
  agent?: AgentSnapshotPayload,
): Promise<ConfirmedDelivery> {
  if (isQueuedDeliveryResult(result)) {
    input.onProviderSwitchQueued?.();
    return "queued";
  }
  await input.onProviderSwitchCommitted?.(agent);
  return "delivered";
}

export async function dispatchComposerAgentMessage(
  input: DispatchComposerAgentMessageInput,
): Promise<ComposerSendOutcome> {
  const wirePayload = splitComposerAttachmentsForSubmit(input.attachments, {
    format: input.attachmentSubmitFormat,
  });
  const clientMessageId = input.messageId ?? generateMessageId();
  const timestamp = new Date();
  const userMessage = createSentUserMessage({
    clientMessageId,
    text: shownWords(input, input.text),
    attachments: input.attachments,
    attachmentSubmitFormat: input.attachmentSubmitFormat,
    timestamp,
  });
  const pendingProviderSwitch = buildPendingProviderSwitch(input, clientMessageId, timestamp);
  input.submission.begin(
    input.agentId,
    userMessage,
    pendingProviderSwitch ? { providerSwitch: pendingProviderSwitch } : undefined,
  );
  const finalText = input.finalText?.then((words) => {
    if (words !== input.text) {
      input.submission.changeText(input.agentId, clientMessageId, shownWords(input, words));
    }
    return words;
  });
  try {
    const ready = whenReady(input, input.text, finalText);
    const outboxEntry = buildOutboxEntry(input, {
      id: clientMessageId,
      text: input.text,
      shownText: shownWords(input, input.text),
      activeTurnBehavior: input.activeTurnBehavior ?? null,
    });
    if (outboxEntry && input.outbox) {
      const delivery = await input.outbox.send(outboxEntry, ready);
      // The list ends the row itself.
      if (isLeftToList(delivery)) return "waiting";
      if (delivery === "queued") input.submission.reject(input.agentId, clientMessageId);
      else input.submission.accept(input.agentId, clientMessageId);
      return "sent";
    }
    const text = agentMessageText((await ready) ?? input.text, input.spoken);
    const { client } = input;
    if (!client) throw new Error(i18n.t("workspace.terminal.hostDisconnected"));
    const files = await prepareMessageFiles(
      { client, uploadImages: input.uploadImages, outbox: input.outbox },
      wirePayload,
    );
    const message: ReadyMessage = {
      client,
      text,
      payload: { messageId: clientMessageId, ...files },
    };
    const delivery = input.stagedProviderSwitch
      ? await switchProviderAndSend(input, input.stagedProviderSwitch, message)
      : await sendToHost(input, message);
    if (delivery === "queued") input.submission.reject(input.agentId, clientMessageId);
    else input.submission.accept(input.agentId, clientMessageId);
    return "sent";
  } catch (error) {
    input.submission.reject(input.agentId, clientMessageId);
    if (error instanceof AgentProviderSwitchError && error.agent) {
      await input.onProviderSwitchCommitted?.(error.agent);
    }
    throw error;
  }
}

function isLeftToList(delivery: OutboxSendResult): boolean {
  return delivery === "waiting" || delivery === "returned";
}

/**
 * Readies a message the to-send list does not take, once the ones before it are there: uploads its
 * pictures, and points its `[Image #N]` numbers at the uploads.
 */
async function prepareMessageFiles(
  input: Pick<DispatchComposerAgentMessageInput, "uploadImages" | "outbox"> & {
    client: ComposerSendClient;
  },
  wirePayload: ReturnType<typeof splitComposerAttachmentsForSubmit>,
) {
  await input.outbox?.whenEarlierSendsEnd();
  const { images, attachments, attachmentRefs } = wirePayload;
  const prepared = await withRetainedAttachments(images, async () => {
    if (input.uploadImages) return { attachments: await input.uploadImages(images) };
    return await prepareImageAttachmentsForSend({ client: input.client, images });
  });
  const uploads = prepared.attachments ?? [];
  return {
    ...(prepared.images ? { images: prepared.images } : {}),
    attachments: [...attachments, ...uploads],
    attachmentRefs: remapImageRefsToUploadedAttachments(attachmentRefs, {
      uploadedCount: uploads.length,
      imageCount: images.length,
      attachmentOffset: attachments.length,
    }),
  };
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
  const sw = input.stagedProviderSwitch;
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
 * The words to send, once the chat is ready for them and the keyboard's last letter is in. The
 * to-send list has the message before that: the box is empty from the tap on.
 */
function whenReady(
  input: Pick<DispatchComposerAgentMessageInput, "waitForAgentArchiveSettled">,
  text: string,
  finalText: Promise<string> | undefined,
): Promise<string> | undefined {
  const settled = input.waitForAgentArchiveSettled?.();
  return settled ? settled.then(() => finalText ?? text) : finalText;
}

/** A message in the chat or the queue. Run results sent with no words of his own show themselves. */
function shownWords(
  input: Pick<DispatchComposerAgentMessageInput, "spoken" | "runResults">,
  words: string,
): string {
  return agentMessageText(words, input.spoken) || appendTodoRunResults("", input.runResults ?? []);
}

function showInQueue(
  input: Pick<DispatchComposerAgentMessageInput, "client" | "agentId" | "stagedProviderSwitch">,
  message: Pick<
    Parameters<typeof buildOptimisticQueueItem>[0],
    "messageId" | "text" | "wirePayload"
  >,
) {
  const { client, agentId, stagedProviderSwitch } = input;
  if (!client?.sync) return { commit: () => {}, rollback: () => {} };
  return optimisticEnqueueAgentMessage(
    { sync: client.sync },
    agentId,
    buildOptimisticQueueItem({ ...message, stagedProviderSwitch }),
  );
}

/**
 * Hands a message to the host's queue. The timeline gets no row until the host dispatches it;
 * until then the queue track shows it optimistically while the send is in flight. A staged
 * provider switch goes with the message: the host switches when the message's turn comes.
 *
 * `activeTurnBehavior` is what the host does with the message once nothing keeps it waiting. It
 * matters while the agent compacts: a steer still steers the answer the compaction interrupted.
 *
 * A message that waits for its host has no queue to stand in yet, so it shows in the chat until it
 * goes out. Returns the message's id once the host has it; null when it waits, when it goes back
 * to the box, or when there was nothing to send.
 */
export async function enqueueComposerAgentMessage(
  input: Omit<
    DispatchComposerAgentMessageInput,
    "submission" | "activeTurnBehavior" | "onProviderSwitchCommitted"
  > & {
    activeTurnBehavior?: DispatchComposerAgentMessageInput["activeTurnBehavior"];
    onProviderSwitchQueued?: () => void;
    /** Told right before the queue shows the message. */
    onShowInQueue?: (messageId: string) => void;
    /** Told right before the queue lets go of a message that was not sent. */
    onSendFailed?: (messageId: string) => void;
  },
): Promise<string | null> {
  const activeTurnBehavior: AgentActiveTurnBehavior = input.activeTurnBehavior ?? "queue";
  const trimmed = input.text.trim();
  const shownText = shownWords(input, trimmed);
  if (!shownText && input.attachments.length === 0) return null;
  const wirePayload = splitComposerAttachmentsForSubmit(input.attachments, {
    format: input.attachmentSubmitFormat,
  });
  const messageId = generateMessageId();
  if (input.client?.sync) input.onShowInQueue?.(messageId);
  let optimistic = showInQueue(input, { messageId, text: shownText, wirePayload });
  const finalText = input.finalText?.then((words) => {
    if (words !== trimmed) {
      optimistic.rollback();
      const text = shownWords(input, words);
      optimistic = showInQueue(input, { messageId, text, wirePayload });
    }
    return words;
  });
  try {
    const ready = whenReady(input, trimmed, finalText);
    const outboxEntry = buildOutboxEntry(input, {
      id: messageId,
      text: trimmed,
      shownText,
      activeTurnBehavior,
    });
    if (outboxEntry && input.outbox) {
      const delivery = await input.outbox.send(outboxEntry, ready);
      if (!isLeftToList(delivery)) {
        optimistic.commit();
        return messageId;
      }
      // No queue on this device can hold it: the list shows it in the chat, or hands it back.
      input.onSendFailed?.(messageId);
      optimistic.rollback();
      return null;
    }
    const text = agentMessageText((await ready) ?? trimmed, input.spoken);
    const { client } = input;
    if (!client) throw new Error(i18n.t("workspace.terminal.hostDisconnected"));
    const { stagedProviderSwitch } = input;
    const queued = {
      messageId,
      // A switch waits its turn behind the running answer.
      activeTurnBehavior: stagedProviderSwitch ? ("queue" as const) : activeTurnBehavior,
      ...(stagedProviderSwitch ? { providerSwitch: stagedProviderSwitch } : {}),
      ...(await prepareMessageFiles(
        { client, uploadImages: input.uploadImages, outbox: input.outbox },
        wirePayload,
      )),
    };
    await sendAndConfirm({
      agentId: input.agentId,
      clientMessageId: messageId,
      text,
      attachments: input.attachments,
      client,
      checkDelivery: input.checkDelivery,
      resendClient: input.resendClient,
      send: (sendClient) => sendClient.sendAgentMessage(input.agentId, text, queued),
    });
    optimistic.commit();
    if (stagedProviderSwitch) input.onProviderSwitchQueued?.();
    return messageId;
  } catch (error) {
    input.onSendFailed?.(messageId);
    optimistic.rollback();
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
