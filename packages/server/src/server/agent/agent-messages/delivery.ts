import {
  AgentModeUnavailableError,
  AgentTurnBusyError,
  AgentTurnChangedError,
  AgentTurnStartTimeoutError,
  isCommand,
  takeOverOnceAccepted,
  type PromptDispatchDisposition,
  type PromptDispatchResult,
} from "../agent-prompt.js";
import type { PluginAccount } from "@getpaseo/plugin/server";
import {
  EMPTY_PLUGIN_ORIGIN,
  intersectDaemonCallers,
  resolveBuiltinServiceAccount,
  SYSTEM_PLUGIN_CALLER,
  type DaemonCaller,
} from "../../authorization/index.js";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { AgentQueueMeta } from "@getpaseo/protocol/sync/resources";
import { randomUUID } from "node:crypto";
import type { UploadedImage, UserMessageAuthor } from "@getpaseo/protocol/agent-types";
import type {
  AgentAttachment,
  InlineAttachmentRef,
  QueuedProviderSwitch,
  UploadedFileAttachment,
} from "@getpaseo/protocol/messages";
import type {
  AgentPromptContentBlock,
  AgentPromptInput,
  AgentTimelineItem,
} from "../agent-sdk-types.js";
import { resolveAgentPrompt, type ResolvedAgentPrompt } from "../prompt-attachments.js";
import {
  envelopeMessage,
  prepareAgentMessage,
  prepareAuthoredMessage,
  type AgentPromptSource,
  type MessageStamp,
} from "./envelope.js";
import {
  describeAgentMessage,
  OWNER_RELAY_GUIDANCE,
  type AgentMessageBehavior,
  type AgentMessageOutcome,
  type QueuedMessageReason,
} from "./guidance.js";
import { findSubmitted } from "./internal/submitted.js";
import {
  toQueuedSenderFromIdentity,
  toUserMessageAuthor,
  type AgentMessageQueueStore,
  type EnqueueStoreInput,
  type MoveStoreResult,
  type PersistedQueuedMessage,
  type PromptCallerIdentity,
  type QueuedMessageSender,
  type QueuedMessageUrgency,
  type WithdrawStoreResult,
} from "./store.js";

/** A message's quiet window closes this long after the latest arrival. */
const QUIET_MS = 2000;
/** Steady arrivals cannot keep a quiet window open longer than this. */
const MAX_COLLECTING_MS = 10_000;
/** A steer the running turn refused is offered again after this long, then at doubling intervals. */
const STEER_RETRY_MS = 5000;
const MAX_STEER_RETRY_MS = 60_000;
/** A provider can put a whole page in its error. */
const MAX_HELD_REASON = 500;
/** Bound how long an urgent enqueue awaits its immediate dispatch attempt before returning queued. */
const IMMEDIATE_DISPATCH_TIMEOUT_MS = 5_000;
/** A steer or interrupt that started no turn on an idle recipient after this long is reported. */
const NOT_STARTED_REPORT_MS = 60_000;

interface Message {
  recipientId: string;
  messageId?: string;
  source?: AgentPromptSource;
  /** Unified sender account (human or service). Service accounts never stamp `user_message.author`. */
  author?: QueuedMessageSender;
  text: string;
  /** Uploaded images are references, read when the message is dispatched. */
  attachments?: readonly AgentAttachment[];
  /** Fork: inline labels on `attachments`. */
  attachmentRefs?: readonly InlineAttachmentRef[];
  sessionMode?: string;
  /** The recipient moves to this provider before the message runs there, alone. */
  providerSwitch?: QueuedProviderSwitch;
  unarchive?: boolean;
  clearPendingPermissions?: boolean;
  /** Absent: queue. */
  activeTurnBehavior?: AgentMessageBehavior;
  /** The sender's identity for retries of `messageId`. Another value under that id conflicts. */
  fingerprint?: string;
  beforeDispatch?: () => void;
  onDispatch?: (disposition: PromptDispatchDisposition) => void;
}
export interface DispatchedAgentMessageReceipt {
  status: "dispatched";
  disposition: PromptDispatchDisposition;
  messageId: string;
  activeTurnBehavior: AgentMessageBehavior;
  /** What happened to the message. */
  guidance: string;
  dispatched: Promise<PromptDispatchDisposition>;
}
export interface QueuedAgentMessageReceipt {
  status: "queued";
  messageId: string;
  activeTurnBehavior: AgentMessageBehavior;
  /** What happens to the message, and how the sender can change it. */
  guidance: string;
  dispatched: Promise<PromptDispatchDisposition>;
}
export type AgentMessageReceipt = DispatchedAgentMessageReceipt | QueuedAgentMessageReceipt;
export type ProjectedAgentMessageReceipt =
  | {
      disposition: PromptDispatchDisposition;
      messageId: string;
      activeTurnBehavior: AgentMessageBehavior;
      guidance: string;
    }
  | {
      deliveryStatus: "queued";
      messageId: string;
      activeTurnBehavior: AgentMessageBehavior;
      guidance: string;
    };

/** Shared wire/tool projection for an observed agent message receipt. */
export function projectAgentMessageReceipt(
  receipt: AgentMessageReceipt,
): ProjectedAgentMessageReceipt {
  if (receipt.status === "queued") {
    return {
      deliveryStatus: "queued",
      messageId: receipt.messageId,
      activeTurnBehavior: receipt.activeTurnBehavior,
      guidance: receipt.guidance,
    };
  }
  return {
    disposition: receipt.disposition,
    messageId: receipt.messageId,
    activeTurnBehavior: receipt.activeTurnBehavior,
    guidance: receipt.guidance,
  };
}

export type DirectSendResult<Result extends PromptDispatchResult> =
  | Result
  | { disposition: "queued"; receipt: QueuedAgentMessageReceipt }
  | { disposition: "dispatched"; receipt: DispatchedAgentMessageReceipt };

function toDirectReceiptResult(
  receipt: AgentMessageReceipt,
):
  | { disposition: "queued"; receipt: QueuedAgentMessageReceipt }
  | { disposition: "dispatched"; receipt: DispatchedAgentMessageReceipt } {
  if (receipt.status === "queued") {
    return { disposition: "queued", receipt };
  }
  return { disposition: "dispatched", receipt };
}
/** What a queued message is. Urgency and the hold change while it waits. */
type QueuedContent = Omit<EnqueueStoreInput, "urgency" | "held" | "insertBeforeId">;
interface Admitted extends QueuedContent {
  /** claimed: a dispatch has it. It leaves the queue when the provider admits the prompt. */
  state: "queued" | "claimed" | "withdrawn" | "rejected";
  /** The behavior requested when this message was admitted. */
  requestedBehavior: AgentMessageBehavior;
  /** A steer or interrupt that was not released yet. After a Stop it waits like any other message. */
  urgency: QueuedMessageUrgency | null;
  /** A Stop found it in the queue. It waits for a prompt admitted after that Stop. */
  held: boolean;
  /** True when explicitly released by Send now (`promote`) and allowed to replace a non-steering turn. */
  promoted: boolean;
  /** A steer that had to wait in the queue. Its fallback is reported once, its delivery later. */
  steerDeferred: boolean;
  /** The running turn refused this steer. It is offered again while the turn runs. */
  retrySteer: boolean;
  /** True when an urgent non-replacing steer was refused with AgentTurnBusyError. */
  steerRefused: boolean;
  /** Its turn did not start in time and still may. Settles, never rejects, once that is known. */
  lateStart: Promise<void> | null;
  outOfBandDeclined: boolean;
  /** Its sender was told that it started no turn. Said once per message. */
  notStartedReported: boolean;
  cancelNotStartedCheck: (() => void) | null;
  /** Settles once the store holds it. Nothing dispatches it before that. */
  saved: Promise<void>;
  /** True once the record exists in the store (for ordering concurrent lazy saves). */
  persisted: boolean;
  /** In-flight immediate dispatch attempt shared by concurrent idempotent retries. */
  immediateAttempt: Promise<AgentMessageReceipt> | null;
  receipt: AgentMessageReceipt;
  resolve(disposition: PromptDispatchDisposition): void;
  reject(error: unknown): void;
  beforeDispatch?: () => void;
  onDispatch?: (disposition: PromptDispatchDisposition) => void;
}
/** A queued message with the provider prompt it becomes. */
interface Ready {
  message: Admitted;
  resolved: ResolvedAgentPrompt;
}
/**
 * A recipient's queue. A dispatch in flight for the recipient is its entry in `releasing`:
 * collecting → waiting → releasing, and Stop moves the queue to held.
 */
interface Inbox {
  /**
   * Admission order. A message stays, in its place, until the provider admits the prompt that
   * carries it, so a Stop or a later prompt always finds it here.
   */
  messages: Admitted[];
  phase:
    | "collecting" // The quiet window is open.
    | "waiting" // The window closed; released as soon as the recipient is idle.
    | "held"; // A Stop held it; released with the recipient's next prompt.
  /** The error, when a failed start holds the queue. Not saved: after a restart it only waits. */
  heldReason: string | null;
  /** Restored at startup, and the recipient's interrupted turn has not been resumed yet. */
  restoring: boolean;
  /** The quiet window while collecting, the busy retry while waiting. */
  cancelTimer(): void;
  cancelCap: (() => void) | null;
  /** The next offer of refused steers to the running turn. */
  cancelSteerRetry: (() => void) | null;
  steerRetryMs: number;
  /** A polling queue step is already in line behind the recipient's current operation. */
  advancing: boolean;
  /** Stops seen. A queue step reserved before a Stop is void, whatever is admitted afterwards. */
  stops: number;
}
interface DispatchRequest {
  recipientId: string;
  messageIds: readonly string[];
  prompt: AgentPromptInput;
  uploadedImages: readonly UploadedImage[];
  /** Per-message uploaded images so multi-row batches keep each image on the row that owns it. */
  uploadedImagesByMessageId: ReadonlyMap<string, readonly UploadedImage[]>;
  /** Who is behind each person's message or owner relay in the batch, so every row keeps its own. */
  authorsByMessageId: ReadonlyMap<string, MessageStamp>;
  /** Resolved live caller for the batch (single sender or system with intersected permissions). */
  caller: DaemonCaller;
  activeTurnBehavior: "steer" | "interrupt";
  idleOnly: boolean;
  /** True when this batch may interrupt/replace an active turn if steering is unavailable. */
  replaceRunning: boolean;
  /**
   * Claim this exact prompt at provider admission. A withdrawn message or a Stop that reached
   * the recipient first invalidates it.
   */
  admit(): boolean;
  sessionMode?: string;
  /** Set when the batch is the one message that carries it. */
  providerSwitch?: QueuedProviderSwitch;
  clearPendingPermissions: boolean;
  unarchive: boolean;
}
/** A prompt that does not wait its turn: a person's, or the daemon's own. */
interface DirectPrompt {
  recipientId: string;
  prompt: AgentPromptInput;
  /** Raw message text when the caller has it, used if queueing behind a boundary. */
  text?: string;
  /** Raw message attachments when the caller has them, used if queueing behind a boundary. */
  attachments?: readonly AgentAttachment[];
  /** Fork: inline labels on the queued attachments if it is queued. */
  attachmentRefs?: readonly InlineAttachmentRef[];
  uploadedImages?: readonly UploadedImage[];
  source?: AgentPromptSource;
  /** Single caller identity; delivery derives the persisted sender if the prompt queues. */
  identity?: PromptCallerIdentity;
  messageId?: string;
  sessionMode?: string;
  providerSwitch?: QueuedProviderSwitch;
  activeTurnBehavior?: QueuedMessageUrgency;
  clearPendingPermissions?: boolean;
  fingerprint?: string;
  unarchive?: boolean;
  onDispatch?: (disposition: PromptDispatchDisposition) => void;
  /** It continues the turn the queue is waiting on, so it takes nothing queued with it. */
  resumesTurn?: boolean;
}
/** The provider prompt a direct prompt became. Unchanged when nothing was queued. */
interface JoinedPrompt {
  prompt: AgentPromptInput;
  uploadedImages: readonly UploadedImage[];
  /** Holds the prompt's author under its message id; empty without an author. */
  authorsByMessageId: ReadonlyMap<string, UserMessageAuthor>;
  messageId?: string;
  sessionMode?: string;
  unarchive: boolean;
}
/** The messages an error concerns. */
type ErrorContext = Pick<DispatchRequest, "recipientId" | "messageIds">;
export type RecipientStartupStatus =
  | { status: "deleted" }
  | { status: "active" | "archived"; clearedMessageIds?: readonly string[] };

/** What became of a steer that could not enter the running turn when it was sent. */
export type SteerReport = { recipientId: string; messageIds: readonly string[] } & (
  | { outcome: "deferred"; reason: string }
  | { outcome: "delivered_late"; disposition: PromptDispatchDisposition; waitedMs: number }
);

interface Dependencies {
  /** Holds every admitted message until the provider takes it. */
  store: AgentMessageQueueStore;
  /** Where uploaded image attachments are read from at dispatch. */
  paseoHome?: string;
  /** What startup recovery may do with a recipient's saved messages. Absent: active. */
  recipientStatus?: (recipientId: string) => Promise<RecipientStartupStatus>;
  /** Called after startup recovery confirms durable removal of `clearedMessageIds` rows. */
  onClearedMessageIdsPurged?: (recipientId: string, ids: readonly string[]) => Promise<void> | void;
  /** The recipient's history, to tell which interrupted dispatches already reached it. */
  readHistory?: (recipientId: string) => Promise<readonly AgentTimelineItem[]>;
  /** A message reached its recipient. Resolves before the message leaves the store. */
  onDelivered?: (
    message: Pick<EnqueueStoreInput, "recipientId" | "id" | "fingerprint">,
  ) => Promise<void>;
  /** Includes admitted starts and provider turns, including compaction. */
  isRunning?: (recipientId: string) => boolean;
  /**
   * The recipient's context is being compacted. Everything waits for the end, steers and
   * interrupts included; only a Send now stops the compaction.
   */
  isCompacting?: (recipientId: string) => boolean;
  /** The recipient's provider can take a message into a running turn. */
  canSteer?: (recipientId: string) => boolean;
  hasPendingPermission?: (recipientId: string) => boolean;
  /**
   * Fork (docs/pause.md): the owner paused the recipient. Nothing is released until it resumes;
   * the recipient's next state change after the resume releases what waited.
   */
  isPaused?: (recipientId: string) => boolean;
  /** Notify when recipient state changes; admission still checks whether it is idle. */
  subscribe?: (listener: (recipientId: string) => void) => () => void;
  /** The recipient accepted a person's or an agent's prompt. Daemon notices do not count. */
  onPrompt?: (recipientId: string) => boolean;
  /**
   * Notify before a recipient's turn is stopped with no prompt replacing it, or, with the `error`,
   * fails because its account's usage is used up.
   */
  onStop?: (listener: (recipientId: string, error?: string) => void) => () => void;
  /** Give up a turn that has not started yet. */
  cancelStart?: (recipientId: string) => Promise<void>;
  /** Notify whenever a recipient no longer has a ready follow-up so a pending turn claim can release. */
  onFollowUpCleared?: (recipientId: string) => void;
  tryRunOutOfBand?(
    request: DispatchRequest,
    onAccepted: () => boolean | void | Promise<boolean | void>,
  ): Promise<boolean>;
  /** Live account lookup for resolving queued batch sender identity at dispatch. */
  resolveSenderAccount?: (sender: QueuedMessageSender) => PluginAccount | null;
  /** Hand a batch to the recipient. Resolves once the provider admitted it. */
  dispatch(request: DispatchRequest): Promise<PromptDispatchDisposition>;
  /** Bound the wait for the provider to admit a direct prompt. Unbounded when absent. */
  awaitStart?(recipientId: string, started: Promise<void>): Promise<void>;
  onError(error: unknown, context: ErrorContext): void;
  /** A steer fell back to the queue, or such a steer reached its recipient. */
  onSteer?: (report: SteerReport) => void;
  /** Return a cancellation function. Production uses the daemon's event loop. */
  schedule?: (
    delayMs: number,
    callback: () => void,
    kind?: "quiet" | "collecting" | "dispatch_deadline" | "not_started",
  ) => () => void;
}
/** Messages that asked for a turn now and got none. They stay in the queue. */
export interface NotStartedReport {
  recipientId: string;
  /** Without those reported before. */
  messages: ReadonlyArray<{ id: string; source: AgentPromptSource | null }>;
  /** Why the start failed. Absent while the start is still under way. */
  error?: unknown;
}
export const RECIPIENT_CLOSURE_REASONS = ["archived", "deleted"] as const;
export type RecipientClosureReason = (typeof RECIPIENT_CLOSURE_REASONS)[number];
export type AgentMessageRemovalReason = "withdrawn" | RecipientClosureReason;

export class AgentMessageWithdrawnError extends DOMException {
  readonly reason: AgentMessageRemovalReason;

  constructor(reason: AgentMessageRemovalReason) {
    super("Agent message withdrawn", "AbortError");
    this.reason = reason;
  }
}

export interface AgentMessageDelivery {
  /**
   * Restore the queues saved before the daemon stopped. Call before finish subscriptions,
   * change request watches and clients can ask about a recipient.
   */
  start(options?: {
    /** Resolves once the recipient's restart resume was sent or abandoned. */
    waitForResume?: (recipientId: string) => Promise<void>;
    /**
     * Recipients that must not start by themselves. Their queue is held, and the daemon's own
     * notices join it, until someone writes to them.
     */
    stopped?: ReadonlySet<string>;
  }): Promise<void>;
  /**
   * Admit a message and resolve once it is saved. A queued one waits for the running turn to
   * end; a steer or an interrupt releases at once, and human or promoted ones take queued items
   * ahead of them.
   */
  enqueue(message: Message): Promise<AgentMessageReceipt>;
  /**
   * Send a prompt directly without sweeping queued messages. Queued messages remain in the queue
   * and dispatch once the turn settles. A non-command prompt that starts after a Stop reopens any
   * Stop-held queue so it drains after this turn. A direct provider switch behind queued messages
   * for the current provider queues behind them so they run on the current provider first.
   */
  sendDirect<Result extends PromptDispatchResult>(
    direct: DirectPrompt,
    send: (joined: JoinedPrompt) => Promise<Result>,
  ): Promise<DirectSendResult<Result>>;
  /**
   * The saved queue in delivery order. `held`: it waits for the recipient's next prompt.
   * `heldReason`: the error, when a failed start holds it.
   */
  list(recipientId: string): Promise<AgentQueueMeta & { items: PersistedQueuedMessage[] }>;
  /** Settles with the delivery of a message still in the queue. Undefined once it has left. */
  dispatchOf(recipientId: string, messageId: string): Promise<unknown> | undefined;
  /** Take one message back, unless a dispatch already has it. */
  withdraw(recipientId: string, messageId: string): Promise<WithdrawStoreResult>;
  /** Fork: put a queued message at `toIndex` of the line, unless a dispatch already has it. */
  move(recipientId: string, messageId: string, toIndex: number): Promise<MoveStoreResult["status"]>;
  /** Fork: take back every queued message a dispatch does not have yet. Returns how many. */
  clear(recipientId: string): Promise<number>;
  /**
   * Fork: pause or resume the queue. Pausing is the hold a Stop leaves; the next prompt still
   * releases it. Returns whether the queue is held now.
   */
  setHeld(recipientId: string, held: boolean): Promise<boolean>;
  /** Release a message now, with everything queued before it. */
  promote(
    recipientId: string,
    messageId: string,
    urgency: QueuedMessageUrgency,
  ): Promise<
    | { status: "promoted"; dispatched: Promise<readonly string[]> }
    | { status: "not_found" | "already_dispatching" }
  >;
  /** Drop the recipient's queue because the recipient is archived or deleted. */
  clearRecipient(
    recipientId: string,
    reason: RecipientClosureReason,
    options?: { actorAgentId?: string; recipientTitle?: string | null },
  ): Promise<void>;
  /** Message IDs currently queued in memory or awaiting startup purge after a failed clear. */
  pendingMessageIds(recipientId: string): string[];
  /** Sources of messages currently queued in memory for `recipientId`. */
  pendingMessageSources(recipientId: string): Array<AgentPromptSource | null>;
  /** Message IDs whose durable clear failed and still require startup purge. */
  unclearedMessageIds(recipientId: string): string[];
  /** Remove matching messages that the queue still owns before dispatcher handoff. */
  withdrawPending(recipientId: string, matches: (source: AgentPromptSource) => boolean): number;
  /** The recipient's saved queue changed. */
  onChange(listener: (recipientId: string) => void): () => void;
  /** A message was admitted to a recipient's queue. */
  onEnqueued(
    listener: (message: {
      recipientId: string;
      id: string;
      source: AgentPromptSource | null;
    }) => void,
  ): () => void;
  /** A message left the queue without being delivered. */
  onWithdrawn(
    listener: (message: {
      recipientId: string;
      recipientTitle?: string | null;
      id: string;
      reason: AgentMessageRemovalReason;
      source: AgentPromptSource | null;
      actorAgentId?: string;
      /** True when startup purged a row whose live archive already announced withdrawal. */
      alreadyAnnounced?: boolean;
    }) => void | Promise<void>,
  ): () => void;
  /** Messages for an idle recipient started no turn: the start failed, or takes over a minute. */
  onNotStarted(listener: (report: NotStartedReport) => void): () => void;
  /**
   * Messages and dispatches that will proceed without a new prompt. Held messages do not count.
   * Pass `{ includeNotifications: false }` to exclude all finish notices (`agent-notification`),
   * or `{ excludeNotificationFrom }` to exclude only `agent-notification` items from those agents.
   */
  hasPending(
    recipientId: string,
    options?: {
      includeNotifications?: boolean;
      excludeNotificationFrom?: ReadonlySet<string>;
    },
  ): boolean;
  /** True when an unheld queued message is ready to drain as soon as the current turn finishes. */
  hasReadyFollowUp(recipientId: string): boolean;
  /** Wake the recipient's queue immediately after its foreground turn finishes. */
  notifyTurnEnded(recipientId: string): void;
  /** Stop admission and wait for the dispatches in flight. The rest of the queue stays saved. */
  close(): Promise<void>;
  /** Completion waits include admitted messages, but return at permission checkpoints and holds. */
  waitForDispatch(recipientId: string, signal: AbortSignal): Promise<void>;
}

const CANNOT_STEER = "the provider cannot take a message into a running turn";

const isQueued = (message: Admitted): boolean => message.state === "queued";
const isWithdrawn = (message: Admitted): boolean => message.state === "withdrawn";
const isUrgent = (message: Admitted): boolean => isQueued(message) && message.urgency !== null;
const isHumanQueued = (message: Admitted): boolean =>
  message.source === null && message.urgency === null;
const isDirectUrgent = (message: Admitted): boolean =>
  isUrgent(message) && (message.promoted || message.source === null);
const canInterruptOrDirectSteer = (message: Admitted): boolean =>
  isUrgent(message) && (message.urgency === "interrupt" || isDirectUrgent(message));
const isOfferable = (message: Admitted): boolean =>
  isQueued(message) &&
  !message.outOfBandDeclined &&
  message.sessionMode === undefined &&
  message.providerSwitch === undefined;
const offerable = ({ message }: Ready): boolean => isOfferable(message);

/** The provider reads a person's command itself, so queuing one asks for no turn. */
const isOwnCommand = (message: {
  source: AgentPromptSource | null | undefined;
  text: string;
}): boolean => message.source === null && isCommand(message.text);

function combine(prompts: AgentPromptInput[]): AgentPromptInput {
  return prompts.every((entry) => typeof entry === "string")
    ? prompts.join("\n\n")
    : prompts.flatMap((entry): AgentPromptContentBlock[] =>
        typeof entry === "string" ? [{ type: "text", text: entry }] : entry,
      );
}

function envelopeEntry({ message, resolved }: Ready): AgentPromptInput {
  return envelopeMessage(resolved.prompt, message.source, message.id).prompt;
}

function formatBatch(batch: Ready[]): AgentPromptInput {
  if (batch.length === 1) {
    const [{ message, resolved }] = batch as [Ready];
    return prepareAgentMessage(resolved.prompt, message.source ?? undefined, message.id).prompt;
  }
  return combine(batch.map(envelopeEntry));
}

const uploadedImagesOf = (batch: Ready[]): UploadedImage[] =>
  batch.flatMap(({ resolved }) => resolved.uploadedImages);
const uploadedImagesByMessageIdOf = (
  batch: Ready[],
): ReadonlyMap<string, readonly UploadedImage[]> =>
  new Map(batch.map(({ message, resolved }) => [message.id, resolved.uploadedImages]));
function stampOf({ source, author }: Admitted): MessageStamp | undefined {
  if (source?.kind === "owner-relay" && source.agentId) return { relayedBy: source.agentId };
  // An agent's message or service account never reads as a person's, whatever else it carries.
  return source ? undefined : toUserMessageAuthor(author);
}
const authorsByMessageIdOf = (batch: Ready[]): ReadonlyMap<string, MessageStamp> =>
  new Map(
    batch.flatMap(({ message }) => {
      const stamp = stampOf(message);
      return stamp ? [[message.id, stamp] as const] : [];
    }),
  );
const messagesOf = (batch: Ready[]): Admitted[] => batch.map(({ message }) => message);
const idsOf = (messages: Admitted[]): string[] => messages.map((message) => message.id);

/** What precedes the first provider switch: the part meant for the current provider. */
function beforeSwitch(messages: Admitted[]): Admitted[] {
  const index = messages.findIndex((message) => message.providerSwitch);
  return index < 0 ? messages : messages.slice(0, index);
}

interface DispatchBoundary {
  readonly prompt: AgentPromptInput;
  readonly source: AgentPromptSource | null | undefined;
  readonly sessionMode?: string;
  readonly providerSwitch?: QueuedProviderSwitch;
}

function travelsAlone(entry: DispatchBoundary): boolean {
  // An owner relay beside the owner's own message would read as the owner's words too: agent-home
  // takes a whole prompt for the owner's unless its last marker says otherwise.
  if (entry.source?.kind === "owner-relay") return true;
  return Boolean(entry.providerSwitch) || (!entry.source && isCommand(entry.prompt));
}

function hasConflictingSessionMode(input: {
  groupMode: string | undefined;
  nextMode: string | undefined;
}): boolean {
  // An explicit sessionMode switches modes for this message and onward, so it cannot coalesce
  // onto an earlier group with either a different mode or an unset (implicit) mode.
  return input.nextMode !== undefined && input.groupMode !== input.nextMode;
}

/**
 * Provider switches, explicitly conflicting session modes and non-agent commands require
 * separate, ordered dispatches.
 */
function dispatchGroups<Entry>(input: {
  entries: readonly Entry[];
  boundaryOf: (entry: Entry) => DispatchBoundary;
}): Entry[][] {
  const groups: Entry[][] = [];
  let group: Entry[] = [];
  let mode: string | undefined;
  for (const entry of input.entries) {
    const boundary = input.boundaryOf(entry);
    if (travelsAlone(boundary)) {
      if (group.length) {
        groups.push(group);
        group = [];
        mode = undefined;
      }
      groups.push([entry]);
      continue;
    }
    if (
      group.length > 0 &&
      hasConflictingSessionMode({ groupMode: mode, nextMode: boundary.sessionMode })
    ) {
      groups.push(group);
      group = [];
      mode = undefined;
    }
    group.push(entry);
    mode ??= boundary.sessionMode;
  }
  if (group.length) groups.push(group);
  return groups;
}

function boundaryOfAdmitted(message: Admitted): DispatchBoundary {
  return {
    prompt: message.text,
    source: message.source,
    sessionMode: message.sessionMode,
    providerSwitch: message.providerSwitch,
  };
}

function modeGroups(messages: readonly Admitted[]): Admitted[][] {
  return dispatchGroups({ entries: messages, boundaryOf: boundaryOfAdmitted });
}

function toUploadedImageAttachments(
  uploadedImages: readonly UploadedImage[] | undefined,
): Array<UploadedFileAttachment & { role: "image" }> {
  return (uploadedImages ?? []).map((image) => ({
    type: "uploaded_file",
    role: "image",
    id: image.id,
    fileName: image.fileName,
    mimeType: image.mimeType,
    size: image.size,
    path: image.path,
  }));
}

function isPlainTextBlock(block: AgentPromptContentBlock): block is { type: "text"; text: string } {
  return block.type === "text" && !("contextKind" in block);
}

function directQueueContent(direct: DirectPrompt): {
  text: string;
  attachments: AgentAttachment[];
} {
  if (direct.text !== undefined || direct.attachments !== undefined) {
    return {
      text: direct.text ?? "",
      attachments: [...(direct.attachments ?? [])],
    };
  }
  const uploadedAttachments = toUploadedImageAttachments(direct.uploadedImages);
  if (typeof direct.prompt === "string") {
    return { text: direct.prompt, attachments: uploadedAttachments };
  }
  const textParts: string[] = [];
  const otherAttachments: AgentAttachment[] = [];
  for (const block of direct.prompt) {
    if (isPlainTextBlock(block)) {
      textParts.push(block.text);
    } else if (block.type !== "image") {
      otherAttachments.push(block);
    }
  }
  return {
    text: textParts.join("\n\n"),
    attachments: [...uploadedAttachments, ...otherAttachments],
  };
}

/**
 * Owns the order in which prompts reach a recipient. Delivery order equals admission order:
 * only a prefix of the queue is ever dispatched, except a command a provider runs out of band.
 *
 * Every prompt for a recipient takes its place when it is admitted, and one operation at a
 * time acts on the queue. A message stays in the queue until the provider admits the prompt
 * that carries it, so agent messages, a person's prompts, and Stop all decide over the same list.
 *
 * The store holds the same queue. A message is saved before admission resolves, marked
 * dispatching before a provider can receive it, and removed once the provider admitted it.
 * The in-memory list decides order and timing; the store decides what survives the daemon.
 */
export function createAgentMessageDelivery(dependencies: Dependencies): AgentMessageDelivery {
  const { store } = dependencies;
  const schedule =
    dependencies.schedule ??
    ((delayMs, callback) => {
      const timer = setTimeout(callback, delayMs);
      timer.unref?.();
      return () => clearTimeout(timer);
    });
  const inboxes = new Map<string, Inbox>();
  const unclearedIds = new Map<string, Set<string>>();
  const releasing = new Map<string, Promise<void>>();
  /** Settled receipts retained while `recordDelivered` + `store.remove` finish asynchronously. */
  const completingReceipts = new Map<
    string,
    { fingerprint: string | undefined; receipt: AgentMessageReceipt }
  >();
  /** Active bounded-wait timers cancelled immediately when delivery closes. */
  const cancelPendingWaits = new Set<() => void>();
  /** Store writes that no caller awaits. Shutdown waits for them. */
  const writes = new Set<Promise<void>>();
  const changeListeners = new Set<(recipientId: string) => void>();
  const enqueuedListeners = new Set<Parameters<AgentMessageDelivery["onEnqueued"]>[0]>();
  const withdrawnListeners = new Set<Parameters<AgentMessageDelivery["onWithdrawn"]>[0]>();
  const notStartedListeners = new Set<Parameters<AgentMessageDelivery["onNotStarted"]>[0]>();
  let closed = false;
  let closing: Promise<void> | undefined;

  const isRunning = (recipientId: string): boolean =>
    Boolean(dependencies.isRunning?.(recipientId));
  const canSteer = (recipientId: string): boolean =>
    dependencies.canSteer ? dependencies.canSteer(recipientId) : true;
  const isHeld = (recipientId: string): boolean => inboxes.get(recipientId)?.phase === "held";
  /**
   * Recipients nobody wrote to since the start that left them stopped, or since a turn of theirs
   * used up the limit. A daemon notice does not wake them.
   */
  const stoppedRecipients = new Set<string>();
  const isPaused = (recipientId: string): boolean => Boolean(dependencies.isPaused?.(recipientId));
  const isCompacting = (recipientId: string): boolean =>
    Boolean(dependencies.isCompacting?.(recipientId));

  function noteUnclearedIds(recipientId: string, ids: Iterable<string>): void {
    const existing = unclearedIds.get(recipientId) ?? new Set<string>();
    for (const id of ids) existing.add(id);
    if (existing.size) unclearedIds.set(recipientId, existing);
  }

  function report(error: unknown, recipientId: string, messageIds: readonly string[] = []): void {
    dependencies.onError(error, { recipientId, messageIds });
  }

  function changed(recipientId: string): void {
    for (const listener of changeListeners) listener(recipientId);
  }

  function announceEnqueued(
    recipientId: string,
    id: string,
    source: AgentPromptSource | null,
  ): void {
    for (const listener of enqueuedListeners)
      try {
        listener({ recipientId, id, source });
      } catch (error) {
        report(error, recipientId, [id]);
      }
  }

  function reportNotStarted(recipientId: string, messages: Admitted[], error?: unknown): void {
    const unreported = messages.filter((message) => !message.notStartedReported);
    for (const message of unreported) message.notStartedReported = true;
    const notStarted: NotStartedReport = {
      recipientId,
      messages: unreported.map(({ id, source }) => ({ id, source })),
      ...(error !== undefined ? { error } : {}),
    };
    for (const listener of notStartedListeners) listener(notStarted);
  }

  /** Watch a message that should start a turn now. One that waits on purpose is left alone. */
  function watchForStart(message: Admitted): void {
    if (!message.urgency || !isQueued(message) || !notStartedListeners.size) return;
    const { recipientId } = message;
    message.cancelNotStartedCheck = schedule(
      NOT_STARTED_REPORT_MS,
      () => {
        message.cancelNotStartedCheck = null;
        const waitsOnPurpose =
          !isUrgent(message) ||
          message.held ||
          isHeld(recipientId) ||
          Boolean(inboxes.get(recipientId)?.restoring) ||
          isRunning(recipientId) ||
          isCompacting(recipientId) ||
          isPaused(recipientId) ||
          Boolean(dependencies.hasPendingPermission?.(recipientId));
        if (closed || !isQueued(message) || waitsOnPurpose) return;
        reportNotStarted(recipientId, [message]);
      },
      "not_started",
    );
  }

  async function announceWithdrawn(
    recipientId: string,
    id: string,
    reason: AgentMessageRemovalReason,
    source: AgentPromptSource | null,
    options?: { actorAgentId?: string; alreadyAnnounced?: boolean; recipientTitle?: string | null },
  ): Promise<void> {
    for (const listener of withdrawnListeners)
      try {
        await listener({
          recipientId,
          ...(options?.recipientTitle !== undefined
            ? { recipientTitle: options.recipientTitle }
            : {}),
          id,
          reason,
          source,
          ...(options?.actorAgentId ? { actorAgentId: options.actorAgentId } : {}),
          ...(options?.alreadyAnnounced ? { alreadyAnnounced: true } : {}),
        });
      } catch (error) {
        report(error, recipientId, [id]);
      }
  }

  /** A store write whose failure is reported. The queue in memory carries on without it. */
  function write(
    operation: Promise<unknown>,
    recipientId: string,
    messageIds: readonly string[] = [],
  ): Promise<void> {
    const written = operation.then(
      () => changed(recipientId),
      (error) => report(error, recipientId, messageIds),
    );
    writes.add(written);
    void written.then(() => writes.delete(written));
    return written;
  }

  /** Tells whether a Stop has reached the recipient since this call. */
  function watchForStop(inbox: Inbox): () => boolean {
    const seen = inbox.stops;
    return () => inbox.stops !== seen;
  }

  function urgencyOf(
    messages: Admitted[],
    activeTurnBehavior: QueuedMessageUrgency | undefined,
  ): QueuedMessageUrgency {
    if (activeTurnBehavior) return activeTurnBehavior;
    return messages.some((message) => message.urgency === "interrupt") ? "interrupt" : "steer";
  }

  function requestFor(
    recipientId: string,
    batch: Ready[],
    stopped: () => boolean,
    options: {
      idleOnly: boolean;
      activeTurnBehavior?: QueuedMessageUrgency;
      allowReplace?: boolean;
    },
  ): DispatchRequest {
    const { idleOnly, activeTurnBehavior, allowReplace = false } = options;
    const messages = messagesOf(batch);
    const resolvedBehavior = urgencyOf(messages, activeTurnBehavior);
    return {
      recipientId,
      idleOnly,
      admit() {
        if (messages.some(isWithdrawn) || stopped()) return false;
        for (const message of messages) message.state = "claimed";
        // Its queue is held, so someone asked for this turn.
        stoppedRecipients.delete(recipientId);
        return true;
      },
      messageIds: idsOf(messages),
      prompt: formatBatch(batch),
      uploadedImages: uploadedImagesOf(batch),
      uploadedImagesByMessageId: uploadedImagesByMessageIdOf(batch),
      authorsByMessageId: authorsByMessageIdOf(batch),
      caller: resolveBatchCaller(messages.map((message) => message.author)),
      // A batch that waited for the turn to end is dispatched idle-only, so it never steers.
      activeTurnBehavior: resolvedBehavior,
      replaceRunning: !idleOnly && (resolvedBehavior === "interrupt" || allowReplace),
      // Every message in a batch belongs to one compatible mode group.
      sessionMode: messages.findLast((message) => message.sessionMode)?.sessionMode,
      providerSwitch: messages[0]?.providerSwitch,
      clearPendingPermissions: messages.some((message) => message.clearPendingPermissions),
      unarchive: messages.some((message) => message.unarchive),
    };
  }

  function resolveBatchCaller(senders: readonly (QueuedMessageSender | undefined)[]): DaemonCaller {
    const resolveSenderAccount = dependencies.resolveSenderAccount;
    if (senders.length === 0) {
      return SYSTEM_PLUGIN_CALLER;
    }
    const resolveOne = (sender: QueuedMessageSender | undefined): DaemonCaller => {
      if (!sender) {
        return SYSTEM_PLUGIN_CALLER;
      }
      const account =
        (sender.service ? resolveBuiltinServiceAccount(sender.accountId) : null) ??
        resolveSenderAccount?.(sender) ??
        null;
      if (!account) {
        return SYSTEM_PLUGIN_CALLER;
      }
      return { account, origin: sender.origin ?? EMPTY_PLUGIN_ORIGIN };
    };
    let merged = resolveOne(senders[0]);
    for (let index = 1; index < senders.length; index += 1) {
      merged = intersectDaemonCallers(merged, resolveOne(senders[index]));
    }
    return merged;
  }

  function clearCap(inbox: Inbox): void {
    inbox.cancelCap?.();
    inbox.cancelCap = null;
  }

  function clearSteerRetry(inbox: Inbox): void {
    inbox.cancelSteerRetry?.();
    inbox.cancelSteerRetry = null;
  }

  function retire(recipientId: string, inbox: Inbox): void {
    inbox.cancelTimer();
    clearCap(inbox);
    clearSteerRetry(inbox);
    if (inboxes.get(recipientId) === inbox) inboxes.delete(recipientId);
  }

  /** The message reached its end: delivered, failed, or withdrawn. */
  function settle(message: Admitted, state: "claimed" | "rejected" | "withdrawn"): void {
    message.state = state;
    message.cancelNotStartedCheck?.();
    message.cancelNotStartedCheck = null;
    const inbox = inboxes.get(message.recipientId);
    const index = inbox?.messages.indexOf(message) ?? -1;
    if (!inbox || index < 0) return;
    inbox.messages.splice(index, 1);
    if (!inbox.messages.length) retire(message.recipientId, inbox);
    notifyIfFollowUpCleared(message.recipientId);
  }

  interface CompletionContext {
    activeTurnBehavior?: AgentMessageBehavior;
    interruptedRunningTurn: boolean;
  }

  function claim(
    message: Admitted,
    disposition: PromptDispatchDisposition,
    completion: CompletionContext,
  ): DispatchedAgentMessageReceipt | null {
    if (isWithdrawn(message)) return null;
    const receipt = dispatchedReceiptFor(message, disposition, completion);
    message.receipt = receipt;
    settle(message, "claimed");
    try {
      message.onDispatch?.(disposition);
    } catch (error) {
      report(error, message.recipientId, [message.id]);
    }
    message.resolve(disposition);
    return receipt;
  }

  function fail(message: Admitted, error: unknown): void {
    if (isWithdrawn(message)) return;
    settle(message, "rejected");
    message.reject(error);
  }

  function withdrawFromInbox(message: Admitted, reason: AgentMessageRemovalReason): void {
    settle(message, "withdrawn");
    message.reject(new AgentMessageWithdrawnError(reason));
  }

  /** The provider may receive these from here on. Returns the ones that are still saved. */
  async function markDispatching(recipientId: string, batch: Ready[]): Promise<Ready[]> {
    if (!batch.length) return [];
    const requested = idsOf(messagesOf(batch));
    try {
      const marked = await store.markDispatching(recipientId, requested, new Date().toISOString());
      changed(recipientId);
      const ids = new Set(marked.map((record) => record.id));
      return batch.filter(({ message }) => ids.has(message.id));
    } catch (error) {
      // Unsaved, nothing goes to the provider. The messages stay queued.
      report(error, recipientId, requested);
      return [];
    }
  }

  /** A dispatch that did not happen leaves its messages queued, each still in its place. */
  async function handBack(recipientId: string, messages: Admitted[]): Promise<void> {
    if (!messages.length) return;
    const ids = idsOf(messages);
    const reverted = write(store.revertDispatching(recipientId, ids), recipientId, ids);
    for (const message of messages) if (message.state === "claimed") message.state = "queued";
    await reverted;
  }

  function completionKey(recipientId: string, id: string): string {
    return `${recipientId}\0${id}`;
  }

  function guidanceFor(source: AgentPromptSource | null, outcome: AgentMessageOutcome): string {
    const guidance = describeAgentMessage(outcome);
    return source?.kind === "owner-relay" ? `${guidance} ${OWNER_RELAY_GUIDANCE}` : guidance;
  }

  function dispatchedReceiptFor(
    message: Admitted,
    disposition: PromptDispatchDisposition,
    completion: CompletionContext,
  ): DispatchedAgentMessageReceipt {
    const activeTurnBehavior: AgentMessageBehavior =
      disposition === "steered"
        ? "steer"
        : (completion.activeTurnBehavior ?? message.urgency ?? message.requestedBehavior);
    return {
      status: "dispatched",
      disposition,
      messageId: message.id,
      activeTurnBehavior,
      guidance: guidanceFor(message.source, {
        status: "dispatched",
        disposition,
        activeTurnBehavior,
        interruptedRunningTurn: completion.interruptedRunningTurn,
      }),
      dispatched: message.receipt.dispatched,
    };
  }

  function describeQueuedMessage(
    recipientId: string,
    source: AgentPromptSource | null,
    options: { reason: QueuedMessageReason; activeTurnBehavior: AgentMessageBehavior },
  ): Pick<AgentMessageReceipt, "activeTurnBehavior" | "guidance"> {
    return {
      activeTurnBehavior: options.activeTurnBehavior,
      guidance: guidanceFor(source, {
        status: "queued",
        reason: options.reason,
        activeTurnBehavior: options.activeTurnBehavior,
        running: isRunning(recipientId),
        canSteer: canSteer(recipientId),
        immediateWhenIdle: !source,
      }),
    };
  }

  function resolveEffectiveBehavior(
    recipientId: string,
    requestedBehavior: AgentMessageBehavior,
  ): AgentMessageBehavior {
    if (requestedBehavior === "steer" && isRunning(recipientId) && !canSteer(recipientId)) {
      return "queue";
    }
    return requestedBehavior;
  }

  function queuedReceiptFor(
    message: Admitted,
    options: { reason: QueuedMessageReason; activeTurnBehavior: AgentMessageBehavior },
  ): Extract<AgentMessageReceipt, { status: "queued" }> {
    return {
      status: "queued",
      messageId: message.id,
      ...describeQueuedMessage(message.recipientId, message.source, options),
      dispatched: message.receipt.dispatched,
    };
  }

  function overrideQueuedReceipt(
    item: Admitted,
  ): Extract<AgentMessageReceipt, { status: "queued" }> | null {
    const inbox = inboxes.get(item.recipientId);
    if (item.held || inbox?.phase === "held") {
      return queuedReceiptFor(item, { reason: "held", activeTurnBehavior: "queue" });
    }
    if (inbox?.restoring) {
      return queuedReceiptFor(item, { reason: "restoring", activeTurnBehavior: "queue" });
    }
    if (isCompacting(item.recipientId)) {
      return queuedReceiptFor(item, { reason: "compacting", activeTurnBehavior: "queue" });
    }
    if (item.steerRefused) {
      return queuedReceiptFor(item, { reason: "steer_refused", activeTurnBehavior: "queue" });
    }
    return null;
  }

  function classifyPostAttemptQueuedReceipt(
    item: Admitted,
    timedOut: boolean,
  ): Extract<AgentMessageReceipt, { status: "queued" }> {
    const override = overrideQueuedReceipt(item);
    if (override) return override;
    if (resolveEffectiveBehavior(item.recipientId, item.requestedBehavior) === "queue") {
      return queuedReceiptFor(item, { reason: "queued", activeTurnBehavior: "queue" });
    }
    if (timedOut) {
      return queuedReceiptFor(item, {
        reason: "dispatch_pending",
        activeTurnBehavior: item.urgency ?? "queue",
      });
    }
    return queuedReceiptFor(item, { reason: "blocked", activeTurnBehavior: "queue" });
  }

  /** The provider admitted these, or already had them. */
  async function complete(
    recipientId: string,
    messages: Admitted[],
    disposition: PromptDispatchDisposition,
    completion: CompletionContext,
  ): Promise<void> {
    if (!messages.length) return;
    const inbox = inboxes.get(recipientId);
    // Sending works again, so a later hold is not about the old error. A hold of now is about the
    // turn these messages started.
    if (inbox && inbox.phase !== "held") inbox.heldReason = null;
    const ids = idsOf(messages);
    const completionEntries: Array<{
      key: string;
      entry: { fingerprint: string | undefined; receipt: AgentMessageReceipt };
    }> = [];
    for (const message of messages) {
      const receipt = claim(message, disposition, completion);
      if (!receipt) continue;
      const key = completionKey(recipientId, message.id);
      const entry = { fingerprint: message.fingerprint, receipt };
      completingReceipts.set(key, entry);
      completionEntries.push({ key, entry });
    }
    // The record goes only after the delivery is recorded elsewhere, so a retry finds one of them.
    const removed = write(
      recordDelivered(messages).then(() => store.remove(recipientId, ids)),
      recipientId,
      ids,
    );
    void removed.finally(() => {
      for (const { key, entry } of completionEntries) {
        if (completingReceipts.get(key) === entry) completingReceipts.delete(key);
      }
    });
    for (const message of messages)
      if (message.steerDeferred)
        dependencies.onSteer?.({
          outcome: "delivered_late",
          recipientId,
          messageIds: [message.id],
          disposition,
          waitedMs: Date.now() - Date.parse(message.enqueuedAt),
        });
    await removed;
  }

  async function recordDelivered(messages: Admitted[]): Promise<void> {
    for (const message of messages)
      try {
        await dependencies.onDelivered?.(message);
      } catch (error) {
        report(error, message.recipientId, [message.id]);
      }
  }

  /** These can never be delivered. They leave the queue so later messages are not stuck. */
  async function discard(recipientId: string, messages: Admitted[], error: unknown): Promise<void> {
    const ids = idsOf(messages);
    const removed = write(store.remove(recipientId, ids), recipientId, ids);
    for (const message of messages) fail(message, error);
    report(error, recipientId, ids);
    await removed;
  }

  /** Fork: the messages in their current place in line, which a move can change after admission. */
  function inLineOrder(recipientId: string, messages: readonly Admitted[]): Admitted[] {
    const line = inboxes.get(recipientId)?.messages ?? [];
    const place = (message: Admitted): number => {
      const index = line.indexOf(message);
      return index === -1 ? Number.MAX_SAFE_INTEGER : index;
    };
    return [...messages].sort((left, right) => place(left) - place(right));
  }

  /** The saved messages of a batch that are still queued, as the prompts they become. */
  async function prepare(recipientId: string, batch: Admitted[]): Promise<Ready[]> {
    await Promise.allSettled(batch.map((message) => message.saved));
    const ready: Ready[] = [];
    for (const message of inLineOrder(recipientId, batch.filter(isQueued))) {
      try {
        const resolved = await resolveAgentPrompt({
          paseoHome: dependencies.paseoHome,
          text: message.text,
          attachments: message.attachments,
          attachmentRefs: message.attachmentRefs ? [...message.attachmentRefs] : undefined,
        });
        ready.push({ message, resolved });
      } catch (error) {
        await discard(recipientId, [message], error);
      }
    }
    return ready.filter(({ message }) => isQueued(message));
  }

  /** One operation per recipient at a time, whether the queue or a person started it. */
  function run(recipientId: string, operation: () => Promise<void>): void {
    const previous = releasing.get(recipientId) ?? Promise.resolve();
    // An operation reports its own failure. The recipient's next one runs regardless.
    const tracked = previous
      .then(operation)
      .catch(() => undefined)
      .then(() => rest(recipientId));
    releasing.set(recipientId, tracked);
    void tracked.then(() => {
      if (releasing.get(recipientId) === tracked) {
        releasing.delete(recipientId);
        notifyIfFollowUpCleared(recipientId);
      }
      return undefined;
    });
  }

  function hasReadyFollowUp(recipientId: string): boolean {
    const inbox = inboxes.get(recipientId);
    if (closed || !inbox || inbox.phase !== "waiting" || inbox.restoring) return false;
    if (dependencies.hasPendingPermission?.(recipientId)) return false;
    return inbox.messages.some(isQueued);
  }

  function notifyIfFollowUpCleared(recipientId: string): void {
    if (!hasReadyFollowUp(recipientId)) {
      dependencies.onFollowUpCleared?.(recipientId);
    }
  }

  /** After an operation, a waiting queue keeps polling for the turn to end. */
  function rest(recipientId: string): void {
    const inbox = inboxes.get(recipientId);
    if (closed || !inbox || inbox.advancing || inbox.phase !== "waiting") return;
    inbox.cancelTimer();
    inbox.cancelTimer = schedule(QUIET_MS, () => attempt(recipientId), "quiet");
  }

  async function clearUrgency(recipientId: string, messages: Admitted[]): Promise<void> {
    if (!messages.length) return;
    for (const message of messages) {
      message.urgency = null;
      message.promoted = false;
    }
    const ids = idsOf(messages);
    await write(store.clearUrgency(recipientId, ids), recipientId, ids);
  }

  /** Report each steer among these once, the first time it has to wait in the queue. */
  function noteDeferred(recipientId: string, messages: Admitted[], reason: string): void {
    reportDeferred(
      recipientId,
      messages.filter((message) => message.urgency === "steer" && !message.steerDeferred),
      reason,
    );
  }

  function reportDeferred(recipientId: string, steers: Admitted[], reason: string): void {
    if (!steers.length) return;
    for (const message of steers) message.steerDeferred = true;
    dependencies.onSteer?.({
      outcome: "deferred",
      recipientId,
      messageIds: idsOf(steers),
      reason,
    });
  }

  /**
   * The running turn refused these. They wait like queued messages, so nothing changes when the
   * turn ends first, and are offered again while it runs.
   */
  async function deferRefusedSteers(
    recipientId: string,
    messages: Admitted[],
    reason: string,
  ): Promise<void> {
    noteDeferred(recipientId, messages, reason);
    for (const message of messages) if (message.urgency === "steer") message.retrySteer = true;
    await clearUrgency(recipientId, messages);
    const inbox = inboxes.get(recipientId);
    if (inbox && !inbox.cancelSteerRetry) scheduleSteerRetry(recipientId, inbox);
  }

  function scheduleSteerRetry(recipientId: string, inbox: Inbox): void {
    inbox.cancelSteerRetry = schedule(inbox.steerRetryMs, () => {
      inbox.cancelSteerRetry = null;
      retrySteers(recipientId, inbox);
    });
    inbox.steerRetryMs = Math.min(inbox.steerRetryMs * 2, MAX_STEER_RETRY_MS);
  }

  function retrySteers(recipientId: string, inbox: Inbox): void {
    if (closed || inboxes.get(recipientId) !== inbox || inbox.phase === "held") return;
    const refused = inbox.messages.filter((message) => message.retrySteer && isQueued(message));
    if (!refused.length) return;
    if (isRunning(recipientId) && canSteer(recipientId) && !isPaused(recipientId)) {
      for (const message of refused) message.urgency ??= "steer";
      lineUp(recipientId, inbox);
    }
    scheduleSteerRetry(recipientId, inbox);
  }

  /** Return `"retry"` to loop with remaining messages, or `"done"` once handled. */
  async function handleDispatchError(input: {
    error: unknown;
    recipientId: string;
    messages: Admitted[];
    request: DispatchRequest;
    stopped: () => boolean;
  }): Promise<"retry" | "done"> {
    const { error, recipientId, messages, request, stopped } = input;
    // A Stop reached the recipient before the provider admitted the prompt.
    if (stopped()) {
      await handBack(recipientId, messages);
      return "done";
    }
    // A withdrawal invalidated this exact prompt, or a steer's turn ended first: try again.
    if (messages.some(isWithdrawn) || error instanceof AgentTurnChangedError) {
      await handBack(recipientId, messages);
      return "retry";
    }
    // Only the messages that asked for the mode can never be delivered. The rest go on.
    if (error instanceof AgentModeUnavailableError) {
      const unavailable = messages.filter((message) => message.sessionMode !== undefined);
      if (unavailable.length) {
        await discard(recipientId, unavailable, error);
        await handBack(
          recipientId,
          messages.filter((message) => message.sessionMode === undefined),
        );
        return "retry";
      }
    }
    if (error instanceof AgentTurnBusyError) {
      await handBack(recipientId, messages);
      // A non-replacing steer that found a busy/non-steering turn drops its urgency so it
      // waits for turn end or the next offer rather than spinning immediately.
      if (!request.idleOnly && !request.replaceRunning && request.activeTurnBehavior === "steer") {
        for (const message of messages) message.steerRefused = true;
        await deferRefusedSteers(
          recipientId,
          messages,
          `the running turn did not take it (${error.message})`,
        );
      }
      return "done";
    }
    // Shutdown cut this dispatch off. The next start tries it again.
    if (closed) {
      await handBack(recipientId, messages);
      return "done";
    }
    // Transient timeouts, non-fatal RPC failures, and rejected turn starts stay queued
    // and hold until the next user prompt instead of dropping batches.
    await handBack(recipientId, messages);
    const inbox = inboxes.get(recipientId);
    // The hold voids the steps of the steers and interrupts that wait behind this one, too.
    const notStarted = new Set([...messages, ...(inbox?.messages.filter(isUrgent) ?? [])]);
    if (inbox) hold(recipientId, inbox, getErrorMessage(error).slice(0, MAX_HELD_REASON));
    report(error, recipientId, request.messageIds);
    reportNotStarted(recipientId, [...notStarted], error);
    if (inbox && error instanceof AgentTurnStartTimeoutError) {
      // The hold is this failure's own. Only a later Stop keeps the queue closed.
      const stoppedSinceHold = watchForStop(inbox);
      const lateStart = error.started
        .then(
          () => settleLateStart(recipientId, messages, stoppedSinceHold),
          () => undefined,
        )
        .finally(() => {
          for (const message of messages) message.lateStart = null;
        });
      for (const message of messages) message.lateStart = lateStart;
    }
    return "done";
  }

  /** The turn started after the wait for it was over, so these are sent and may not go out again. */
  async function settleLateStart(
    recipientId: string,
    messages: Admitted[],
    stopped: () => boolean,
  ): Promise<void> {
    if (closed) return;
    await complete(recipientId, messages.filter(isQueued), "turn_started", {
      interruptedRunningTurn: false,
    });
    await reopenHeld(recipientId, stopped);
  }

  /**
   * A message whose own turn may still start goes out only once that turn did not. An interrupt
   * gives that turn up, since it may hang. False when it could not, and the queue is held again.
   */
  async function settleLateStarts(
    recipientId: string,
    batch: Admitted[],
    activeTurnBehavior: QueuedMessageUrgency | undefined,
  ): Promise<boolean> {
    const lateStarts = batch.flatMap(({ lateStart }) => lateStart ?? []);
    if (!lateStarts.length) return true;
    if (urgencyOf(batch, activeTurnBehavior) === "interrupt") {
      try {
        await dependencies.cancelStart?.(recipientId);
      } catch (error) {
        const inbox = inboxes.get(recipientId);
        if (inbox) hold(recipientId, inbox, getErrorMessage(error).slice(0, MAX_HELD_REASON));
        report(error, recipientId, idsOf(batch));
        return false;
      }
    }
    await Promise.all(lateStarts);
    return true;
  }

  /** Dispatch one batch. A batch that finds the recipient stopped, or busy when idle-only, stays queued. */
  async function deliver(
    recipientId: string,
    batch: Admitted[],
    stopped: () => boolean,
    options: {
      idleOnly: boolean;
      activeTurnBehavior?: QueuedMessageUrgency;
      allowReplace?: boolean;
      onDispatched?: (ids: readonly string[]) => void;
    },
  ): Promise<void> {
    for (;;) {
      if (!(await settleLateStarts(recipientId, batch, options.activeTurnBehavior))) return;
      const prepared = await prepare(recipientId, batch);
      if (!prepared.length || stopped() || closed) return;
      const dispatching = await markDispatching(recipientId, prepared);
      if (!dispatching.length) return;
      const messages = messagesOf(dispatching);
      if (stopped() || closed) return handBack(recipientId, messages);
      if (messages.some(isWithdrawn)) {
        await handBack(recipientId, messages);
        continue;
      }
      const request = requestFor(recipientId, dispatching, stopped, options);
      try {
        const runningAtDispatch = isRunning(recipientId);
        for (const message of messages) {
          message.beforeDispatch?.();
        }
        const disposition = await dependencies.dispatch(request);
        await complete(recipientId, messages, disposition, {
          activeTurnBehavior: request.activeTurnBehavior,
          interruptedRunningTurn: runningAtDispatch,
        });
        options.onDispatched?.(idsOf(messages));
        return;
      } catch (error) {
        const outcome = await handleDispatchError({
          error,
          recipientId,
          messages,
          request,
          stopped,
        });
        if (outcome === "retry") continue;
        return;
      }
    }
  }

  /** A provider may run a command beside the turn. Each message is offered once, alone. */
  async function offerOutOfBand(
    recipientId: string,
    candidates: Admitted[],
    stopped: () => boolean,
    stillDue: () => boolean = () => true,
    onDispatched?: (ids: readonly string[]) => void,
  ): Promise<void> {
    const tryRunOutOfBand = dependencies.tryRunOutOfBand;
    if (!tryRunOutOfBand) return;
    const due = (): boolean => !closed && !stopped() && stillDue();
    for (const candidate of candidates) {
      if (!due()) return;
      if (!isOfferable(candidate)) continue;
      const prepared = (await prepare(recipientId, [candidate])).filter(offerable);
      if (!due() || !prepared.length) continue;
      const [ready] = prepared as [Ready];
      const { message } = ready;
      if (!isQueued(message)) continue;
      const request = requestFor(recipientId, [ready], stopped, { idleOnly: true });
      let acceptedByProvider = false;
      let marked = false;
      try {
        const accepted = await tryRunOutOfBand(request, async () => {
          acceptedByProvider = true;
          if (isWithdrawn(message) || stopped()) return false;
          const dispatching = await markDispatching(recipientId, [ready]);
          if (!dispatching.length) return false;
          marked = true;
          if (!request.admit()) {
            await handBack(recipientId, [message]);
            return false;
          }
          message.beforeDispatch?.();
          return true;
        });
        if (accepted) {
          await complete(recipientId, [message], "out_of_band", {
            activeTurnBehavior: request.activeTurnBehavior,
            interruptedRunningTurn: isRunning(recipientId),
          });
          onDispatched?.([message.id]);
        } else if (!acceptedByProvider) {
          message.outOfBandDeclined = true;
        }
      } catch (error) {
        if (isWithdrawn(message) || (stopped() && isQueued(message))) {
          if (marked) await handBack(recipientId, [message]);
        } else if (!acceptedByProvider && !isRunning(recipientId)) {
          // The provider never saw it: the recipient could not wake up. Keep the message.
          await handleDispatchError({ error, recipientId, messages: [message], request, stopped });
        } else {
          await discard(recipientId, [message], error);
        }
      }
    }
  }

  /**
   * Dispatch what the latest steer or interrupt releases: it does not jump the queue, so
   * everything admitted before it goes first. The first compatible boundary group runs now
   * (respecting provider switches, conflicting session modes and non-agent commands), and
   * later groups follow as turns end. False when nothing may go into the running turn.
   */
  async function release(
    recipientId: string,
    ahead: Admitted[],
    stopped: () => boolean,
    onDispatched?: (ids: readonly string[]) => void,
  ): Promise<boolean> {
    const last = ahead.findLastIndex(isUrgent);
    if (last < 0) return false;
    const prefix = ahead.slice(0, last + 1).filter(isQueued);
    const [first] = prefix;
    if (!first) return false;
    // Only releasing the switch itself replaces the running turn with it.
    if (first.providerSwitch && !isUrgent(first)) {
      if (isRunning(recipientId))
        noteDeferred(recipientId, prefix, "a queued provider switch goes first");
      return false;
    }
    // Do not jump over a queued provider switch ahead of urgent items.
    const segment = first.providerSwitch ? prefix : beforeSwitch(prefix);
    const behavior: QueuedMessageUrgency = prefix.some((message) => message.urgency === "interrupt")
      ? "interrupt"
      : "steer";
    const sweepsHumanQueued = prefix.some(isDirectUrgent);
    const replaceActiveTurn = behavior === "interrupt" || sweepsHumanQueued;
    const running = isRunning(recipientId);
    // While a turn is running, agent steers and interrupts leave human-queued items untouched.
    // Once idle, release in strict FIFO order so agent steers never overtake waiting human items.
    const released =
      sweepsHumanQueued || !running
        ? segment
        : segment.filter((message) => !isHumanQueued(message));
    const [head] = released;
    if (!head) return false;
    const now = head.providerSwitch ? [head] : (modeGroups(released)[0] ?? []);
    // A non-steering provider keeps agent/finish steer messages queued until turn end rather
    // than interrupting it. Human promotions ("Send now") and interrupts still replace it.
    if (running && behavior === "steer" && !replaceActiveTurn && !canSteer(recipientId)) {
      noteDeferred(recipientId, released, CANNOT_STEER);
      await clearUrgency(recipientId, released);
      return false;
    }
    // The rest follows when the turn these start ends. Persist the downgrade before dispatching
    // so a daemon restart while the first group runs does not revive consumed urgency.
    const nowIds = new Set(idsOf(now));
    const deferred = prefix.filter((message) => isUrgent(message) && !nowIds.has(message.id));
    noteDeferred(recipientId, deferred, "an earlier message goes in a prompt of its own");
    await clearUrgency(recipientId, deferred);
    await deliver(recipientId, now, stopped, {
      idleOnly: !replaceActiveTurn && isHumanQueued(head),
      activeTurnBehavior: behavior,
      allowReplace: replaceActiveTurn,
      onDispatched,
    });
    return true;
  }

  /**
   * Move the queue forward: a steer or an interrupt takes it now, a closed window once the turn
   * has ended.
   * `ahead` is what was admitted before this step got in line; it leaves later messages alone.
   */
  async function advance(
    recipientId: string,
    inbox: Inbox,
    admitted: Admitted[],
    stopped: () => boolean,
    onDispatched?: (ids: readonly string[]) => void,
  ): Promise<void> {
    await Promise.allSettled(admitted.map((message) => message.saved));
    // At a used-up limit another agent's message tries alone, and what waits does not fail with it.
    const triesLimit = stoppedRecipients.has(recipientId) && inbox.heldReason !== null;
    const ahead = inLineOrder(recipientId, admitted).filter(
      (message) => !(triesLimit && message.held),
    );
    if (stopped() || inbox.restoring || isPaused(recipientId)) return;
    const urgent = ahead.filter(isUrgent);
    // They keep their urgency, so a steer still enters the turn an automatic compaction pauses.
    if (isCompacting(recipientId) && !urgent.some((message) => message.promoted)) return;
    if (urgent.length) {
      // A command the provider runs beside the turn replaces nothing, so it takes nothing along.
      await offerOutOfBand(recipientId, beforeSwitch(urgent), stopped, () => true, onDispatched);
      if (await release(recipientId, ahead, stopped, onDispatched)) return;
    }
    const waiting = (): boolean => inbox.phase === "waiting" && !inbox.restoring;
    if (!waiting()) return;
    const running = (): boolean => waiting() && isRunning(recipientId);
    if (running())
      await offerOutOfBand(recipientId, beforeSwitch(ahead), stopped, running, onDispatched);
    // Later mode groups stay queued for the turn ends that follow.
    if (waiting() && !isRunning(recipientId))
      await deliver(recipientId, modeGroups(ahead.filter(isQueued))[0] ?? [], stopped, {
        idleOnly: true,
        onDispatched,
      });
  }

  /**
   * Line up a queue step behind the recipient's current operation, for what is queued now.
   * A Stop voids the steps reserved before it: what they covered waits for the next prompt.
   */
  function lineUp(
    recipientId: string,
    inbox: Inbox,
    hooks?: {
      onStart?: () => void;
      onDispatched?: (ids: readonly string[]) => void;
      onDone?: () => void;
    },
  ): void {
    const ahead = [...inbox.messages];
    const stopped = watchForStop(inbox);
    run(recipientId, async () => {
      hooks?.onStart?.();
      try {
        if (!stopped()) await advance(recipientId, inbox, ahead, stopped, hooks?.onDispatched);
      } finally {
        hooks?.onDone?.();
      }
    });
  }

  /** Polling lines up one step at a time; a steer or an interrupt always reserves its own place. */
  function nudge(recipientId: string, inbox: Inbox): void {
    if (inbox.advancing) return;
    inbox.advancing = true;
    lineUp(recipientId, inbox, {
      onStart: () => {
        inbox.advancing = false;
      },
    });
  }

  /** The quiet window closed, a retry came due, or the recipient settled. */
  function attempt(recipientId: string): void {
    const inbox = inboxes.get(recipientId);
    if (closed || !inbox || inbox.phase === "held" || inbox.restoring) return;
    inbox.cancelTimer();
    clearCap(inbox);
    inbox.phase = "waiting";
    // A paused recipient polls nothing; its resume is a state change, which calls this again.
    if (isPaused(recipientId)) return;
    const running = isRunning(recipientId);
    if (running) inbox.cancelTimer = schedule(QUIET_MS, () => attempt(recipientId), "quiet");
    const hasSteerableUrgent = inbox.messages.some(
      (message) =>
        canInterruptOrDirectSteer(message) || (isUrgent(message) && canSteer(recipientId)),
    );
    if (running && !hasSteerableUrgent)
      noteDeferred(recipientId, inbox.messages.filter(isQueued), CANNOT_STEER);
    const hasOfferable = Boolean(dependencies.tryRunOutOfBand) && inbox.messages.some(isOfferable);
    if (running && !hasOfferable && !hasSteerableUrgent) return;
    nudge(recipientId, inbox);
  }

  function emptyInbox(): Inbox {
    return {
      messages: [],
      phase: "waiting",
      heldReason: null,
      restoring: false,
      cancelTimer: () => {},
      cancelCap: null,
      cancelSteerRetry: null,
      steerRetryMs: STEER_RETRY_MS,
      advancing: false,
      stops: 0,
    };
  }

  function admit(
    item: Admitted,
    insertBeforeId?: string,
  ): { kind: "scheduled"; done: Promise<void> } | { kind: "restoring" } | { kind: "queued" } {
    const inbox = inboxes.get(item.recipientId) ?? emptyInbox();
    inboxes.set(item.recipientId, inbox);
    const insertIndex = insertBeforeId
      ? inbox.messages.findIndex((entry) => entry.id === insertBeforeId)
      : -1;
    if (insertIndex >= 0) inbox.messages.splice(insertIndex, 0, item);
    else inbox.messages.push(item);
    if (
      stoppedRecipients.has(item.recipientId) &&
      isDaemonNotice(item.source) &&
      inbox.messages.every((message) => message === item || message.held)
    ) {
      item.held = true;
      item.urgency = null;
      inbox.phase = "held";
      return { kind: "queued" };
    }
    inbox.cancelTimer();
    const batchesInQuietWindow =
      item.source?.kind === "agent-notification" && item.urgency !== "interrupt";
    if (item.urgency && !batchesInQuietWindow) {
      // A steer or an interrupt closes the window and releases at once without waiting for the
      // quiet spell; reserving its place now stops a later prompt from overtaking it.
      clearCap(inbox);
      inbox.phase = "waiting";
      if (inbox.restoring) {
        return { kind: "restoring" };
      }
      return { kind: "scheduled", done: lineUpAttempt(item.recipientId, inbox) };
    }
    if (!item.source) {
      // A non-agent queued message skips the coalescing quiet window: it starts a turn now if the
      // recipient is idle, or waits for the running turn to end.
      clearCap(inbox);
      inbox.phase = "waiting";
      attempt(item.recipientId);
      return { kind: "queued" };
    }
    inbox.cancelTimer = schedule(QUIET_MS, () => attempt(item.recipientId), "quiet");
    const hasWaitingHuman =
      inbox.phase === "waiting" &&
      inbox.messages.some((entry) => isQueued(entry) && entry.source === null);
    if (inbox.phase === "collecting" || (hasWaitingHuman && inbox.cancelCap)) {
      return { kind: "queued" };
    }
    // Keep `waiting` intact when a human prompt is waiting so turn end drains immediately, while
    // still capping continuous finish reports at MAX_COLLECTING_MS.
    if (!hasWaitingHuman) inbox.phase = "collecting";
    inbox.cancelCap = schedule(MAX_COLLECTING_MS, () => attempt(item.recipientId), "collecting");
    return { kind: "queued" };
  }

  function createAdmitted(
    content: QueuedContent,
    state: Pick<Admitted, "urgency" | "held" | "requestedBehavior">,
    receipt: Pick<AgentMessageReceipt, "activeTurnBehavior" | "guidance">,
  ): Admitted {
    let resolve!: Admitted["resolve"];
    let reject!: Admitted["reject"];
    const dispatched = new Promise<PromptDispatchDisposition>((accepted, failed) => {
      resolve = accepted;
      reject = failed;
    });
    void dispatched.catch(() => undefined);
    return {
      ...content,
      ...state,
      receipt: { status: "queued", messageId: content.id, ...receipt, dispatched },
      resolve,
      reject,
      state: "queued",
      promoted: false,
      steerDeferred: false,
      retrySteer: false,
      steerRefused: false,
      lateStart: null,
      outOfBandDeclined: false,
      notStartedReported: false,
      cancelNotStartedCheck: null,
      saved: Promise.resolve(),
      persisted: false,
      immediateAttempt: null,
    };
  }

  function receiptFor(
    recipientId: string,
    activeTurnBehavior: AgentMessageBehavior,
    source: AgentPromptSource | null,
  ): Pick<AgentMessageReceipt, "activeTurnBehavior" | "guidance"> {
    return isCompacting(recipientId)
      ? describeQueuedMessage(recipientId, source, {
          reason: "compacting",
          activeTurnBehavior: "queue",
        })
      : describeQueuedMessage(recipientId, source, { reason: "queued", activeTurnBehavior });
  }

  /** The store is called before this first yields. */
  async function save(item: Admitted, insertBeforeId?: string): Promise<void> {
    const { recipientId, id } = item;
    try {
      if (!item.text.trim() && !item.attachments.length) {
        throw new Error("Agent message is empty");
      }
      const inboxMessages = inboxes.get(recipientId)?.messages;
      const itemIndex = inboxMessages ? inboxMessages.indexOf(item) : -1;
      const nextPersistedId =
        itemIndex >= 0
          ? inboxMessages?.slice(itemIndex + 1).find((entry) => entry.persisted)?.id
          : undefined;
      const storeInsertBeforeId = nextPersistedId ?? insertBeforeId;
      const result = await store.enqueue({
        recipientId,
        id,
        enqueuedAt: item.enqueuedAt,
        text: item.text,
        attachments: item.attachments,
        ...(item.attachmentRefs ? { attachmentRefs: item.attachmentRefs } : {}),
        source: item.source,
        ...(item.author ? { author: item.author } : {}),
        sessionMode: item.sessionMode,
        providerSwitch: item.providerSwitch,
        unarchive: item.unarchive,
        clearPendingPermissions: item.clearPendingPermissions,
        fingerprint: item.fingerprint,
        urgency: item.urgency,
        held: item.held,
        ...(storeInsertBeforeId ? { insertBeforeId: storeInsertBeforeId } : {}),
      });
      if (result.status === "conflict") throw new Error("agent_request_key_conflict");
      if (result.status === "full")
        throw new Error(`Agent ${recipientId} already has ${result.limit} queued messages`);
      item.persisted = true;
      if (isWithdrawn(item)) {
        // Withdrawn while an async store.enqueue was in flight; clean up so it cannot replay.
        void write(store.remove(recipientId, [id]), recipientId, [id]);
        return;
      }
      // A dispatch the store never saw removed already reached the recipient.
      if (result.status === "duplicate" && result.record.state === "dispatching") {
        claim(item, "turn_started", { interruptedRunningTurn: false });
      }
      changed(recipientId);
    } catch (error) {
      fail(item, error);
      throw error;
    }
  }

  function prepareDirectPrompt(direct: DirectPrompt): JoinedPrompt {
    const own = prepareAuthoredMessage({
      prompt: direct.prompt,
      source: direct.source,
      id: direct.messageId,
      author: toUserMessageAuthor(toQueuedSenderFromIdentity(direct.identity)),
    });
    return {
      prompt: own.prompt,
      uploadedImages: direct.uploadedImages ?? [],
      authorsByMessageId: own.authorsByMessageId,
      messageId: own.messageId,
      sessionMode: direct.sessionMode,
      unarchive: direct.unarchive !== false,
    };
  }

  /**
   * The stopped recipient stays stopped. Its queue, steers and interrupts included, waits until
   * a later prompt reopens it or a queued item is promoted.
   */
  function hold(recipientId: string, inbox: Inbox, reason: string | null = null): void {
    inbox.cancelTimer();
    clearCap(inbox);
    clearSteerRetry(inbox);
    inbox.phase = "held";
    inbox.heldReason = reason;
    inbox.stops++;
    noteDeferred(recipientId, inbox.messages, "the queue is on hold");
    for (const message of inbox.messages) {
      message.urgency = null;
      message.promoted = false;
      message.retrySteer = false;
      message.held = true;
    }
    void write(store.markHeld(recipientId), recipientId);
    notifyIfFollowUpCleared(recipientId);
  }

  /** A prompt admitted after a Stop unpauses any held queue so it drains after this turn. */
  async function reopenHeld(recipientId: string, stopped: () => boolean): Promise<void> {
    const inbox = inboxes.get(recipientId);
    if (closed || stopped() || !inbox) return;
    if (inbox.phase !== "held" && !inbox.messages.some((message) => message.held)) return;
    for (const message of inbox.messages) message.held = false;
    inbox.phase = "waiting";
    if (inbox.messages.length) {
      await write(store.clearHeld(recipientId), recipientId);
    } else {
      changed(recipientId);
    }
    if (!closed && !stopped() && !isRunning(recipientId)) {
      attempt(recipientId);
    }
  }

  /** Without a message admitted since the Stop, the queue is held again. */
  function holdIfNothingReopensIt(recipientId: string): void {
    const inbox = inboxes.get(recipientId);
    if (inbox?.messages.every((message) => message.held))
      hold(recipientId, inbox, inbox.heldReason);
  }

  /** Settle the dispatches a crash or shutdown interrupted, from what the history shows. */
  async function reconcile(recipientId: string, interrupted: Admitted[]): Promise<void> {
    let history: readonly AgentTimelineItem[] = [];
    try {
      history = (await dependencies.readHistory?.(recipientId)) ?? [];
    } catch (error) {
      // Without a history, send again: a repeat is recoverable and a lost message is not.
      report(error, recipientId, idsOf(interrupted));
    }
    const queued = interrupted.filter(isQueued);
    const submitted = findSubmitted(history, queued);
    await complete(
      recipientId,
      queued.filter((message) => submitted.has(message.id)),
      "turn_started",
      { interruptedRunningTurn: false },
    );
    await handBack(
      recipientId,
      queued.filter((message) => !submitted.has(message.id)),
    );
  }

  /**
   * The recipient's restart resume is over, so its restored queue may move. Only the first call
   * moves it. `reserve` takes the queue step the caller already has in mind; otherwise an urgent
   * message gets one. Returns the step it reserved.
   */
  function releaseRestored(
    recipientId: string,
    inbox: Inbox,
    reserve?: () => Promise<void>,
  ): Promise<void> | null {
    if (!inbox.restoring) return null;
    inbox.restoring = false;
    if (closed || inboxes.get(recipientId) !== inbox) return null;
    if (reserve) return reserve();
    if (inbox.messages.some(isUrgent)) return lineUpAttempt(recipientId, inbox);
    attempt(recipientId);
    return null;
  }

  function restore(
    recipientId: string,
    records: PersistedQueuedMessage[],
    waitForResume: ((recipientId: string) => Promise<void>) | undefined,
  ): void {
    const existing = inboxes.get(recipientId);
    const admitted = new Set(existing?.messages.map((message) => message.id));
    const saved = records.filter((record) => !admitted.has(record.id));
    if (!saved.length) return;
    const restored = saved.map(
      ({ seq: _seq, state: _state, dispatchAttemptedAt: _at, ...record }) => {
        const item = createAdmitted(
          record,
          {
            urgency: record.urgency,
            held: record.held,
            requestedBehavior: record.urgency ?? "queue",
          },
          receiptFor(recipientId, record.urgency ?? "queue", record.source),
        );
        item.persisted = true;
        return item;
      },
    );
    const inbox = existing ?? emptyInbox();
    if (!existing && saved.every((record) => record.held)) inbox.phase = "held";
    inbox.messages.unshift(...restored);
    inbox.restoring = true;
    inboxes.set(recipientId, inbox);
    if (stoppedRecipients.has(recipientId)) hold(recipientId, inbox);
    const interrupted = restored.filter((_, index) => saved[index]!.state === "dispatching");
    if (interrupted.length) run(recipientId, () => reconcile(recipientId, interrupted));
    void Promise.resolve(waitForResume?.(recipientId))
      .catch((error) => report(error, recipientId))
      .then(() => releaseRestored(recipientId, inbox));
  }

  const unsubscribe = dependencies.subscribe?.((recipientId) => {
    if (inboxes.get(recipientId)?.phase === "waiting" && !isRunning(recipientId))
      attempt(recipientId);
  });
  const unsubscribeStop = dependencies.onStop?.((recipientId, error) => {
    const inbox = inboxes.get(recipientId);
    if (!inbox) return;
    if (error) {
      const next = inbox.messages.find(isQueued);
      // Nothing waits, or it goes to another provider: that one may try.
      if (!next || next.providerSwitch) return;
      stoppedRecipients.add(recipientId);
    }
    hold(recipientId, inbox, error?.slice(0, MAX_HELD_REASON));
  });

  async function drain(): Promise<void> {
    const saves = Array.from(inboxes.values()).flatMap((inbox) =>
      inbox.messages.map((message) => message.saved),
    );
    await Promise.allSettled([...saves, ...releasing.values()]);
    await Promise.all(writes);
  }

  /**
   * The recipient takes a new turn's request. A queue restored for after its restart resume
   * stops waiting when the request replaces that resume.
   */
  function takeOver(recipientId: string, reserve?: () => Promise<void>): Promise<void> | null {
    if (!dependencies.onPrompt?.(recipientId)) return null;
    const inbox = inboxes.get(recipientId);
    return inbox ? releaseRestored(recipientId, inbox, reserve) : null;
  }

  function isDaemonNotice(source: AgentPromptSource | null | undefined): boolean {
    return source?.kind === "agent-notification" || source?.kind === "change-request-update";
  }

  /** The daemon's own notices do not take the recipient over. */
  function isRequest(source: AgentPromptSource | null | undefined): boolean {
    return !source || source.kind === "agent-message";
  }

  /** Reserve the recipient's next queue step; resolves when that step is over. */
  function lineUpAttempt(
    recipientId: string,
    inbox: Inbox,
    onDispatched?: (ids: readonly string[]) => void,
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      lineUp(recipientId, inbox, { onDispatched, onDone: resolve });
    });
  }

  const isDispatched = (message: Admitted): boolean => message.receipt.status === "dispatched";

  async function awaitImmediateAttempt(
    item: Admitted,
    attemptDone: Promise<void>,
  ): Promise<AgentMessageReceipt> {
    await item.saved;
    if (isDispatched(item)) return item.receipt;
    type WaitOutcome =
      | { kind: "dispatched" }
      | { kind: "settled_error"; error: unknown }
      | { kind: "attempt_done" }
      | { kind: "timeout" };
    const dispatchedWait: Promise<WaitOutcome> = item.receipt.dispatched.then(
      () => ({ kind: "dispatched" as const }),
      (error: unknown) => ({ kind: "settled_error" as const, error }),
    );
    const doneWait: Promise<WaitOutcome> = attemptDone.then(() => ({
      kind: "attempt_done" as const,
    }));
    let cancelTimeout: (() => void) | undefined;
    const timeoutWait = new Promise<WaitOutcome>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        cancelPendingWaits.delete(cancel);
        resolve({ kind: "timeout" });
      };
      const cancelScheduled = schedule(IMMEDIATE_DISPATCH_TIMEOUT_MS, finish, "dispatch_deadline");
      const cancel = () => {
        cancelScheduled();
        finish();
      };
      cancelPendingWaits.add(cancel);
      cancelTimeout = () => {
        settled = true;
        cancelScheduled();
        cancelPendingWaits.delete(cancel);
      };
    });
    let outcome: WaitOutcome;
    try {
      outcome = await Promise.race([dispatchedWait, doneWait, timeoutWait]);
    } finally {
      cancelTimeout?.();
    }
    if (outcome.kind === "settled_error") {
      throw outcome.error;
    }
    if (outcome.kind === "dispatched" || isDispatched(item)) {
      return item.receipt;
    }
    const receipt = classifyPostAttemptQueuedReceipt(item, outcome.kind === "timeout");
    item.receipt = receipt;
    return receipt;
  }

  function findDuplicate(
    recipientId: string,
    id: string,
    fingerprint: string | undefined,
  ):
    | { kind: "completing"; receipt: AgentMessageReceipt }
    | { kind: "queued"; item: Admitted }
    | null {
    const completing = completingReceipts.get(completionKey(recipientId, id));
    if (completing) {
      if (completing.fingerprint !== fingerprint) throw new Error("agent_request_key_conflict");
      return { kind: "completing", receipt: completing.receipt };
    }
    const queued = inboxes.get(recipientId)?.messages.find((entry) => entry.id === id);
    if (!queued) return null;
    if (queued.fingerprint !== fingerprint) throw new Error("agent_request_key_conflict");
    return { kind: "queued", item: queued };
  }

  async function receiptForQueuedDuplicate(queued: Admitted): Promise<AgentMessageReceipt> {
    await queued.saved;
    if (queued.immediateAttempt) return await queued.immediateAttempt;
    if (isDispatched(queued)) return queued.receipt;
    if (isQueued(queued)) {
      const override = overrideQueuedReceipt(queued);
      if (override) return override;
    }
    return queued.receipt;
  }

  function awaitDuplicate(
    duplicate: NonNullable<ReturnType<typeof findDuplicate>>,
  ): Promise<AgentMessageReceipt> {
    return duplicate.kind === "completing"
      ? Promise.resolve(duplicate.receipt)
      : receiptForQueuedDuplicate(duplicate.item);
  }

  function startImmediateAttempt(item: Admitted, attemptDone: Promise<void>): void {
    const immediateAttempt = awaitImmediateAttempt(item, attemptDone).finally(() => {
      if (item.immediateAttempt === immediateAttempt) item.immediateAttempt = null;
    });
    void immediateAttempt.catch(() => undefined);
    item.immediateAttempt = immediateAttempt;
  }

  function buildAdmittedItem(
    message: Message,
    id: string,
    attachments: AgentAttachment[],
  ): Admitted {
    const requestedBehavior = message.activeTurnBehavior ?? "queue";
    const activeTurnBehavior = resolveEffectiveBehavior(message.recipientId, requestedBehavior);
    const source = message.source ?? null;
    const urgency: QueuedMessageUrgency | null =
      activeTurnBehavior === "queue" ? null : activeTurnBehavior;
    const item = createAdmitted(
      {
        recipientId: message.recipientId,
        id,
        enqueuedAt: new Date().toISOString(),
        text: message.text,
        attachments,
        ...(message.attachmentRefs ? { attachmentRefs: message.attachmentRefs } : {}),
        source,
        ...(message.author ? { author: message.author } : {}),
        sessionMode: message.sessionMode,
        providerSwitch: message.providerSwitch,
        unarchive: message.unarchive !== false,
        clearPendingPermissions: message.clearPendingPermissions === true,
        fingerprint: message.fingerprint,
      },
      { urgency, held: false, requestedBehavior },
      receiptFor(message.recipientId, activeTurnBehavior, source),
    );
    item.beforeDispatch = message.beforeDispatch;
    item.onDispatch = message.onDispatch;
    if (activeTurnBehavior !== requestedBehavior)
      reportDeferred(message.recipientId, [item], CANNOT_STEER);
    return item;
  }

  async function enqueueMessage(
    message: Message,
    options: {
      insertBeforeId?: string;
      awaitImmediateAttempt?: boolean;
    } = {},
  ): Promise<AgentMessageReceipt> {
    if (closed) throw new Error("Agent message delivery is closed");
    const { recipientId, fingerprint } = message;
    const { insertBeforeId } = options;
    const attachments = [...(message.attachments ?? [])];
    if (!message.text.trim() && !attachments.length) {
      throw new Error("Agent message is empty");
    }
    const id = message.messageId ?? randomUUID();
    const duplicate = findDuplicate(recipientId, id, fingerprint);
    if (duplicate) return await awaitDuplicate(duplicate);

    const item = buildAdmittedItem(message, id, attachments);
    const waitForImmediateAttempt = options.awaitImmediateAttempt !== false;
    const admitted = admit(item, insertBeforeId);
    item.saved = save(item, insertBeforeId);
    item.saved.catch(() => undefined);
    if (waitForImmediateAttempt && admitted.kind === "scheduled") {
      startImmediateAttempt(item, admitted.done);
    }
    await item.saved;
    watchForStart(item);
    announceEnqueued(recipientId, id, item.source);
    const asksForTurn = isRequest(item.source) && !isOwnCommand(item);
    const released = asksForTurn ? takeOver(recipientId) : null;
    if (isDispatched(item)) {
      return item.receipt;
    }
    if (admitted.kind === "restoring" && released) {
      // It was held for the resume it has just replaced, so it goes now.
      if (waitForImmediateAttempt) startImmediateAttempt(item, released);
    } else if (admitted.kind === "restoring" && waitForImmediateAttempt) {
      const receipt = queuedReceiptFor(item, {
        reason: "restoring",
        activeTurnBehavior: "queue",
      });
      item.receipt = receipt;
      return receipt;
    }
    return item.immediateAttempt ? await item.immediateAttempt : item.receipt;
  }

  function enqueueDirect(input: {
    direct: DirectPrompt;
    insertBeforeId?: string;
  }): Promise<AgentMessageReceipt> {
    const { direct, insertBeforeId } = input;
    const { text, attachments } = directQueueContent(direct);
    return enqueueMessage(
      {
        recipientId: direct.recipientId,
        messageId: direct.messageId,
        source: direct.source,
        author: toQueuedSenderFromIdentity(direct.identity),
        text,
        attachments,
        attachmentRefs: direct.attachmentRefs,
        sessionMode: direct.sessionMode,
        providerSwitch: direct.providerSwitch,
        unarchive: direct.unarchive,
        clearPendingPermissions: direct.clearPendingPermissions,
        activeTurnBehavior: direct.activeTurnBehavior ?? "interrupt",
        fingerprint: direct.fingerprint,
        onDispatch: direct.onDispatch,
      },
      { insertBeforeId, awaitImmediateAttempt: false },
    );
  }

  async function withdraw(recipientId: string, messageId: string): Promise<WithdrawStoreResult> {
    const result = await store.withdraw(recipientId, messageId);
    const message = inboxes.get(recipientId)?.messages.find((entry) => entry.id === messageId);
    if (result.status === "withdrawn") {
      if (message) withdrawFromInbox(message, "withdrawn");
      holdIfNothingReopensIt(recipientId);
      changed(recipientId);
      await announceWithdrawn(recipientId, messageId, "withdrawn", result.item.source);
    }
    // The provider admitted it and the store already let it go.
    if (result.status === "not_found" && message?.state === "claimed")
      return { status: "already_dispatching" };
    return result;
  }

  return {
    async start({ waitForResume, stopped } = {}) {
      for (const recipientId of stopped ?? []) stoppedRecipients.add(recipientId);
      const queues = new Map<string, PersistedQueuedMessage[]>();
      for (const record of await store.listAll()) {
        const queue = queues.get(record.recipientId) ?? [];
        queue.push(record);
        queues.set(record.recipientId, queue);
      }
      for (const [recipientId, records] of queues) {
        const recipient = (await dependencies.recipientStatus?.(recipientId)) ?? {
          status: "active" as const,
        };
        const clearedIds =
          recipient.status === "deleted" || !recipient.clearedMessageIds?.length
            ? null
            : new Set(recipient.clearedMessageIds);
        const purged = records.filter(
          (record) =>
            recipient.status === "deleted" ||
            (clearedIds !== null && clearedIds.has(record.id)) ||
            (recipient.status === "archived" && !record.unarchive),
        );
        if (purged.length) {
          const purgedIds = purged.map((record) => record.id);
          await store.remove(recipientId, purgedIds);
          if (clearedIds !== null) {
            const removedClearedIds = purgedIds.filter((id) => clearedIds.has(id));
            if (removedClearedIds.length) {
              await dependencies.onClearedMessageIdsPurged?.(recipientId, removedClearedIds);
            }
          }
          const reason = recipient.status === "deleted" ? "deleted" : "archived";
          for (const record of purged)
            await announceWithdrawn(recipientId, record.id, reason, record.source, {
              alreadyAnnounced: clearedIds !== null && clearedIds.has(record.id),
            });
        }
        restore(
          recipientId,
          records.filter((record) => !purged.includes(record)),
          waitForResume,
        );
      }
    },
    enqueue(message) {
      return enqueueMessage(message);
    },
    async sendDirect<Result extends PromptDispatchResult>(
      direct: DirectPrompt,
      send: (joined: JoinedPrompt) => Promise<Result>,
    ): Promise<DirectSendResult<Result>> {
      const { recipientId } = direct;
      // A retried direct send whose earlier attempt was queued must return that queued entry
      // rather than duplicating or interrupting the turn ahead of it.
      if (direct.messageId) {
        const duplicate = findDuplicate(recipientId, direct.messageId, direct.fingerprint);
        if (duplicate) {
          return toDirectReceiptResult(await awaitDuplicate(duplicate));
        }
      }

      const stopsBefore = inboxes.get(recipientId)?.stops ?? 0;
      const stopped = () => (inboxes.get(recipientId)?.stops ?? 0) !== stopsBefore;
      const hasHeldMessages = (): boolean =>
        Boolean(inboxes.get(recipientId)?.messages.some((message) => message.held));
      const placeInQueue = (): { insertBeforeId: string | undefined } | null => {
        if (closed) return null;
        if (isCompacting(recipientId) && !direct.resumesTurn) return { insertBeforeId: undefined };
        if (!direct.providerSwitch) return null;
        const current = [...(inboxes.get(recipientId)?.messages ?? [])];
        const ahead = beforeSwitch(current);
        return ahead.some(isQueued) ? { insertBeforeId: current[ahead.length]?.id } : null;
      };

      // A direct provider switch must not move queued messages meant for the current provider
      // onto the target provider, so queue it right after them and release them first.
      const boundary = placeInQueue();
      if (boundary) {
        const receipt = await enqueueDirect({ direct, insertBeforeId: boundary.insertBeforeId });
        return toDirectReceiptResult(receipt);
      }

      return new Promise<DirectSendResult<Result>>((resolve, reject) => {
        run(recipientId, async () => {
          let result: Result;
          let joined: JoinedPrompt;
          try {
            const deferredBoundary = placeInQueue();
            if (deferredBoundary) {
              const receipt = await enqueueDirect({
                direct,
                insertBeforeId: deferredBoundary.insertBeforeId,
              });
              resolve(toDirectReceiptResult(receipt));
              return;
            }
            joined = prepareDirectPrompt(direct);
            result = await send(joined);
          } catch (error) {
            reject(error);
            return;
          }
          if (!direct.resumesTurn && isRequest(direct.source)) {
            // Beside this step, so later operations do not wait for the turn to start.
            void takeOverOnceAccepted({
              prompt: joined.prompt,
              result,
              takeOver: () => void takeOver(recipientId),
            });
          }
          resolve(result);
          const mayReopenHeld = !direct.resumesTurn && !isCommand(direct.prompt);
          if (mayReopenHeld && hasHeldMessages() && result.disposition === "turn_started") {
            try {
              await (dependencies.awaitStart?.(recipientId, result.started) ?? result.started);
            } catch {
              return;
            }
          }
          if (mayReopenHeld) {
            if (!stopped()) stoppedRecipients.delete(recipientId);
            await reopenHeld(recipientId, stopped);
          }
        });
      });
    },
    async list(recipientId) {
      const stale = unclearedIds.get(recipientId);
      const items = (await store.listByRecipient(recipientId)).filter(
        (item) => !stale?.has(item.id),
      );
      const inbox = inboxes.get(recipientId);
      const held = inbox?.phase === "held";
      return { held, ...(held && inbox.heldReason ? { heldReason: inbox.heldReason } : {}), items };
    },
    dispatchOf(recipientId, messageId) {
      return inboxes.get(recipientId)?.messages.find((message) => message.id === messageId)?.receipt
        .dispatched;
    },
    withdraw,
    async clear(recipientId) {
      if (closed) throw new Error("Agent message delivery is closed");
      let removed = 0;
      for (const item of await store.listByRecipient(recipientId)) {
        if ((await withdraw(recipientId, item.id)).status === "withdrawn") removed++;
      }
      return removed;
    },
    async setHeld(recipientId, held) {
      if (closed) throw new Error("Agent message delivery is closed");
      const inbox = inboxes.get(recipientId);
      if (!inbox || inbox.messages.length === 0) return isHeld(recipientId);
      if (held) {
        if (inbox.phase !== "held") {
          hold(recipientId, inbox);
          changed(recipientId);
        }
        return true;
      }
      if (inbox.phase !== "held") return false;
      stoppedRecipients.delete(recipientId);
      for (const message of inbox.messages) message.held = false;
      inbox.phase = "waiting";
      // Saved so a restart does not hold the queue again.
      await store.clearHeld(recipientId);
      changed(recipientId);
      attempt(recipientId);
      return false;
    },
    async move(recipientId, messageId, toIndex) {
      if (closed) throw new Error("Agent message delivery is closed");
      const inbox = inboxes.get(recipientId);
      const message = inbox?.messages.find((entry) => entry.id === messageId);
      // The provider admitted it and the store may already have let it go.
      if (message && !isQueued(message)) return "already_dispatching";
      const result = await store.move(recipientId, messageId, toIndex);
      if (result.status !== "moved") return result.status;
      const place = new Map(result.items.map((record, index) => [record.id, index]));
      // Messages still being saved are the newest; they stay at the back in arrival order.
      const at = (entry: Admitted): number => place.get(entry.id) ?? Number.MAX_SAFE_INTEGER;
      inboxes.get(recipientId)?.messages.sort((left, right) => at(left) - at(right));
      changed(recipientId);
      return "moved";
    },
    async promote(recipientId, messageId, requested) {
      if (closed) throw new Error("Agent message delivery is closed");
      // A provider may take a steer during a compaction and hold it until the end.
      const urgency = isCompacting(recipientId) ? "interrupt" : requested;
      const before = inboxes.get(recipientId);
      const stopped = before ? watchForStop(before) : () => false;
      const result = await store.promote(recipientId, messageId, urgency);
      if (result.status !== "promoted") return { status: result.status };
      // Send now is a person asking for the turn, whoever wrote the message.
      const asksForTurn = result.promoted.some((record) => !isOwnCommand(record));
      const inbox = inboxes.get(recipientId);
      // A Stop that arrived during the write holds the queue it just released.
      if (!inbox || stopped()) {
        if (asksForTurn) void takeOver(recipientId);
        changed(recipientId);
        return { status: "promoted", dispatched: Promise.resolve([]) };
      }
      const promoted = new Set(result.promoted.map((record) => record.id));
      for (const message of inbox.messages) {
        if (!promoted.has(message.id)) continue;
        message.urgency = urgency;
        message.held = false;
        message.promoted = true;
      }
      inbox.cancelTimer();
      clearCap(inbox);
      inbox.phase = "waiting";
      const dispatchedIds: string[] = [];
      const sendPromoted = (): Promise<void> =>
        lineUpAttempt(recipientId, inbox, (ids) => {
          dispatchedIds.push(...ids);
        });
      // A takeover that releases a restored queue sends the promoted messages as that release.
      const released = asksForTurn ? takeOver(recipientId, sendPromoted) : null;
      const dispatched = (released ?? sendPromoted()).then(() => {
        if (dispatchedIds.length === 0) changed(recipientId);
        return dispatchedIds;
      });
      return { status: "promoted", dispatched };
    },
    async clearRecipient(recipientId, reason, options) {
      stoppedRecipients.delete(recipientId);
      // A copy: withdrawing takes the message out of the inbox.
      const inboxMessages = inboxes.get(recipientId)?.messages.slice() ?? [];
      for (const message of inboxMessages) withdrawFromInbox(message, reason);
      let removed: PersistedQueuedMessage[] = [];
      let clearFailed = false;
      try {
        removed = await store.clearRecipient(recipientId);
      } catch (error) {
        clearFailed = true;
        throw error;
      } finally {
        const sourcesById = new Map<string, AgentPromptSource | null>();
        for (const message of inboxMessages) sourcesById.set(message.id, message.source);
        for (const record of removed) {
          if (!sourcesById.has(record.id)) sourcesById.set(record.id, record.source);
        }
        if (clearFailed) {
          if (sourcesById.size) noteUnclearedIds(recipientId, sourcesById.keys());
        } else {
          unclearedIds.delete(recipientId);
        }
        if (sourcesById.size) {
          changed(recipientId);
          for (const [id, source] of sourcesById) {
            await announceWithdrawn(recipientId, id, reason, source, {
              actorAgentId: options?.actorAgentId,
              recipientTitle: options?.recipientTitle,
            });
          }
        }
      }
    },
    pendingMessageIds(recipientId) {
      const ids = new Set<string>(unclearedIds.get(recipientId));
      for (const message of inboxes.get(recipientId)?.messages ?? []) ids.add(message.id);
      return Array.from(ids);
    },
    pendingMessageSources(recipientId) {
      return (inboxes.get(recipientId)?.messages ?? []).map((message) => message.source);
    },
    unclearedMessageIds(recipientId) {
      return Array.from(unclearedIds.get(recipientId) ?? []);
    },
    withdrawPending(recipientId, matches) {
      const withdrawn = (inboxes.get(recipientId)?.messages ?? []).filter(
        (message) => isQueued(message) && message.source !== null && matches(message.source),
      );
      if (!withdrawn.length) return 0;
      for (const message of withdrawn) withdrawFromInbox(message, "withdrawn");
      const ids = idsOf(withdrawn);
      void write(store.remove(recipientId, ids), recipientId, ids);
      for (const message of withdrawn)
        void announceWithdrawn(recipientId, message.id, "withdrawn", message.source);
      holdIfNothingReopensIt(recipientId);
      return withdrawn.length;
    },
    onChange(listener) {
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    onEnqueued(listener) {
      enqueuedListeners.add(listener);
      return () => enqueuedListeners.delete(listener);
    },
    onWithdrawn(listener) {
      withdrawnListeners.add(listener);
      return () => withdrawnListeners.delete(listener);
    },
    onNotStarted(listener) {
      notStartedListeners.add(listener);
      return () => notStartedListeners.delete(listener);
    },
    hasPending(recipientId, options) {
      const inbox = inboxes.get(recipientId);
      if (!inbox || inbox.phase === "held" || isPaused(recipientId)) return false;
      return inbox.messages.some((message) => {
        if (
          options?.includeNotifications === false &&
          message.source?.kind === "agent-notification"
        ) {
          return false;
        }
        if (
          options?.excludeNotificationFrom &&
          message.source?.kind === "agent-notification" &&
          options.excludeNotificationFrom.has(message.source.agentId)
        ) {
          return false;
        }
        return true;
      });
    },
    hasReadyFollowUp,
    notifyTurnEnded(recipientId) {
      const inbox = inboxes.get(recipientId);
      if (closed || !inbox || inbox.phase !== "waiting" || inbox.restoring) return;
      if (!isRunning(recipientId)) attempt(recipientId);
    },
    async waitForDispatch(recipientId, signal) {
      signal.throwIfAborted();
      const waiting = Array.from(inboxes.get(recipientId)?.messages ?? [], (message) =>
        message.receipt.dispatched.catch((error) => {
          if (message.state !== "withdrawn") throw error;
          return undefined;
        }),
      );
      let unsubscribeCheckpoint: (() => void) | undefined;
      let onChange: ((agentId: string) => void) | undefined;
      const checkpoint = new Promise<void>((resolve) => {
        const check = (agentId: string) => {
          if (agentId !== recipientId) return;
          if (
            dependencies.hasPendingPermission?.(recipientId) ||
            isHeld(recipientId) ||
            isPaused(recipientId)
          )
            resolve();
        };
        unsubscribeCheckpoint = dependencies.subscribe?.(check);
        // A refused turn start holds the queue after the recipient's last state event.
        onChange = check;
        changeListeners.add(check);
        check(recipientId);
      });
      let aborted!: () => void;
      const cancellation = new Promise<never>((_resolve, reject) => {
        aborted = () => reject(new DOMException("Wait aborted", "AbortError"));
        signal.addEventListener("abort", aborted, { once: true });
      });
      try {
        await Promise.race([
          Promise.all([releasing.get(recipientId), ...waiting]),
          cancellation,
          checkpoint,
        ]);
      } finally {
        signal.removeEventListener("abort", aborted);
        unsubscribeCheckpoint?.();
        if (onChange) changeListeners.delete(onChange);
      }
    },
    close() {
      if (closing) return closing;
      closed = true;
      unsubscribe?.();
      unsubscribeStop?.();
      for (const cancel of cancelPendingWaits) cancel();
      for (const [recipientId, inbox] of inboxes) {
        inbox.cancelTimer();
        clearCap(inbox);
        clearSteerRetry(inbox);
        dependencies.onFollowUpCleared?.(recipientId);
      }
      closing = drain();
      return closing;
    },
  };
}
