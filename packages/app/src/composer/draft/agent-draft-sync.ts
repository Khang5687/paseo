import type {
  AgentDraft,
  AgentDraftAttachment,
  AgentDraftSnapshotSummary,
  AgentDraftState,
  SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
import type { AttachmentMetadata, UserComposerAttachment } from "@/attachments/types";
import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import { joinDrafts } from "@/composer/draft/join-drafts";
import { isUnknownDeliveryOutcome } from "@/composer/submission/delivery";
import { UserComposerAttachmentSchema } from "@/stores/draft-store/state";
import type { DraftInput, DraftLifecycleState } from "@/stores/draft-store";
import { z } from "zod";

// At most ~3 pushes a second while typing.
export const DRAFT_PUSH_INTERVAL_MS = 350;
// Remote text waits while the local user typed this recently.
export const DRAFT_TYPING_GUARD_MS = 2000;
// Another device that types when the drafts are joined saves its own words over them once or twice,
// before it shows the joined ones. Nobody read and changed the joined draft this fast.
const JOIN_UNSEEN_MS = 1500;
// On a slow link that takes longer. Until then the words tell whether the other device saw them.
const JOIN_SETTLE_MS = 10_000;
const RECENT_PUSH_LIMIT = 8;
const IMAGE_RETRY_MS = 2000;
const MAX_IMAGE_TRIES = 3;
// The daemon refuses to read back larger draft uploads.
const MAX_SYNCED_IMAGE_BYTES = 20 * 1024 * 1024;

const WireImageSchema = z.object({ mimeType: z.string(), fileName: z.string().nullable() });

interface DraftSubscriptionObserver {
  snapshot(response: { state: AgentDraftState | null }): void;
  update(message: SessionOutboundMessage): void;
  error?(error: unknown): void;
}

export interface AgentDraftSubscription {
  subscribe(observer: DraftSubscriptionObserver): () => void;
  release(): Promise<void>;
}

export interface AgentDraftSyncClient {
  observeAgentDraft(agentId: string): AgentDraftSubscription;
  setAgentDraft(input: {
    agentId: string;
    text: string;
    attachments: AgentDraftAttachment[];
    updatedAt: number;
    baseRevision: number | null;
    reason?: "edit" | "sent";
  }): Promise<{ accepted: boolean; state: AgentDraftState | null }>;
  restoreAgentDraft(
    agentId: string,
    snapshotId: string,
  ): Promise<{ state: AgentDraftState | null }>;
  getAgentDraftUpload(agentId: string, uploadId: string): Promise<{ data: string }>;
  uploadFile(input: {
    fileName: string;
    mimeType: string;
    bytes: Uint8Array;
  }): Promise<{ file: { id: string } | null; error: string | null }>;
}

export interface LocalDraft {
  input: DraftInput;
  lifecycle: DraftLifecycleState;
  version: number;
  updatedAt: number;
  synced: boolean;
}

/**
 * What this device knows of a draft beyond its own copy. It outlives the controller, which stops
 * each time the app or the chat leaves the screen. Every key is a `draftContentKey`.
 */
export interface DraftBase {
  /** The last draft this device and the daemon both had; null: not known. */
  shared: string | null;
  /** He wrote something else since `shared`, and no answer said that the daemon has it. */
  isPastShared: boolean;
  /** The last drafts this device saved, or may have (no answer came), newest first. */
  pushed: { key: string; text: string }[];
  /**
   * Words he wrote offline, the draft `shown` that brought them to the daemon at `savedAt`, alone or
   * joined with others, and the draft the daemon had before. Until the other devices show it too,
   * their drafts join these words.
   */
  kept: {
    own: DraftInput;
    shown: { key: string; text: string };
    before: string;
    savedAt: number;
  } | null;
}

export function createDraftBase(): DraftBase {
  return { shared: null, isPastShared: false, pushed: [], kept: null };
}

/** The device's copy of the draft (the draft store) and the editor showing it. */
export interface AgentDraftSyncLocal {
  read(): LocalDraft | null;
  subscribe(listener: () => void): () => void;
  /** Stores the daemon's draft as already synced and shows its text in the editor. */
  apply(input: DraftInput, updatedAt: number): void;
  /** Stores a draft the daemon does not have yet, and shows its text in the editor. */
  replace(input: DraftInput): void;
  readonly base: DraftBase;
  markSynced(version: number): void;
  setImageUploadId(imageId: string, uploadId: string): void;
}

export interface AgentDraftSyncMedia {
  readImageBytes(metadata: AttachmentMetadata): Promise<Uint8Array>;
  saveImage(input: {
    base64: string;
    mimeType: string;
    fileName: string | null;
  }): Promise<AttachmentMetadata>;
}

export interface AgentDraftSyncOptions {
  agentId: string;
  client: AgentDraftSyncClient;
  local: AgentDraftSyncLocal;
  media: AgentDraftSyncMedia;
  onHistory: (history: AgentDraftSnapshotSummary[]) => void;
  now?: () => number;
}

const EMPTY_INPUT: DraftInput = { text: "", attachments: [] };

function contentOf(draft: LocalDraft | null): DraftInput {
  return draft?.lifecycle === "active" ? draft.input : EMPTY_INPUT;
}

/**
 * Images sync once their bytes live on the daemon; until then they stay on this device.
 * Image metadata names device-local storage, so only the upload and its type travel.
 */
export function toWireAttachments(attachments: UserComposerAttachment[]): AgentDraftAttachment[] {
  return attachments.flatMap((attachment): AgentDraftAttachment[] => {
    if (attachment.kind === "image") {
      const { uploadId, mimeType, fileName } = attachment.metadata;
      return uploadId
        ? [{ kind: "image", uploadId, value: { fileName: fileName ?? null, mimeType } }]
        : [];
    }
    const value = sortKeysDeep(attachment);
    if (attachment.kind === "file") {
      return [{ kind: "file", uploadId: attachment.attachment.id, value }];
    }
    return [{ kind: attachment.kind, value }];
  });
}

/** Devices rebuild attachments in different key orders; the wire form sorts them. */
function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeysDeep((value as Record<string, unknown>)[key])]),
  );
}

export function draftContentKey(input: {
  text: string;
  attachments: AgentDraftAttachment[];
}): string {
  return JSON.stringify([
    input.text,
    // Image metadata names device-local storage, so images compare by upload.
    input.attachments.map((attachment) =>
      attachment.kind === "image"
        ? `image:${attachment.uploadId}`
        : `${attachment.kind}:${JSON.stringify(sortKeysDeep(attachment.value))}`,
    ),
  ]);
}

function localContentKey(input: DraftInput): string {
  return draftContentKey({ text: input.text, attachments: toWireAttachments(input.attachments) });
}

const EMPTY_KEY = localContentKey(EMPTY_INPUT);

/**
 * Words typed here that the daemon never got, and other words another device saved meanwhile: his
 * own first, then the others. One that already holds the other is enough. When the others were joined
 * to one of his `earlier` drafts, his words now take its place there.
 */
export function mergeDrafts(
  mine: DraftInput,
  theirs: DraftInput,
  earlier: string[] = [],
): DraftInput {
  if (holdsDraft(mine, theirs)) return mine;
  if (holdsDraft(theirs, mine)) return theirs;
  const old = earlier.find((text) => text.trim() !== "" && holdsLines(theirs.text, text));
  if (old === undefined) return joinDrafts(mine, theirs);
  const held = new Set(mine.attachments.map(attachmentKey));
  const others = theirs.attachments.filter((attachment) => !held.has(attachmentKey(attachment)));
  return {
    text: replaceLines(theirs.text, old, mine.text),
    attachments: [...mine.attachments, ...others],
  };
}

function holdsLines(text: string, lines: string): boolean {
  return `\n${text}\n`.includes(`\n${lines}\n`);
}

function replaceLines(text: string, lines: string, by: string): string {
  const at = `\n${text}\n`.indexOf(`\n${lines}\n`);
  return text.slice(0, at) + by + text.slice(at + lines.length);
}

function holdsDraft(outer: DraftInput, inner: DraftInput): boolean {
  if (!holdsWords(outer.text.trim(), inner.text.trim())) return false;
  const held = new Set(outer.attachments.map(attachmentKey));
  return inner.attachments.every((attachment) => held.has(attachmentKey(attachment)));
}

/** As whole lines, or as the beginning he typed on from: "no" is not in "look at the notes". */
function holdsWords(outer: string, inner: string): boolean {
  if (inner === "" || outer === inner) return true;
  if (outer.startsWith(inner) && /\s/.test(outer.charAt(inner.length))) return true;
  return holdsLines(outer, inner);
}

/** `text` was typed on from `before`, by someone who had not seen `shown` yet. */
function goesOnFrom(text: string, before: string, shown: string): boolean {
  if (text === "" || isEditOf(text, shown)) return false;
  return text.startsWith(before) || before.startsWith(text);
}

/** Most of the shorter text still stands at the start and the end of the other. */
function isEditOf(text: string, shown: string): boolean {
  const length = Math.min(text.length, shown.length);
  let start = 0;
  while (start < length && text[start] === shown[start]) start += 1;
  let end = 0;
  while (end < length - start && text.at(-1 - end) === shown.at(-1 - end)) end += 1;
  return start + end > length / 2;
}

function attachmentKey(attachment: UserComposerAttachment): string {
  if (attachment.kind === "image") {
    return `image:${attachment.metadata.uploadId ?? attachment.metadata.id}`;
  }
  return JSON.stringify(sortKeysDeep(attachment));
}

function isPendingImage(
  attachment: UserComposerAttachment,
): attachment is Extract<UserComposerAttachment, { kind: "image" }> {
  return attachment.kind === "image" && !attachment.metadata.uploadId;
}

/**
 * Keeps one agent chat draft in step with the daemon while the chat is on screen.
 * Last write wins; local typing holds off remote text for a moment. Words typed offline push on
 * reconnect; when another device wrote other words meanwhile, the box keeps both.
 */
export class AgentDraftSyncController {
  private readonly agentId: string;
  private readonly client: AgentDraftSyncClient;
  private readonly local: AgentDraftSyncLocal;
  private readonly media: AgentDraftSyncMedia;
  private readonly onHistory: (history: AgentDraftSnapshotSummary[]) => void;
  private readonly now: () => number;

  private subscription: AgentDraftSubscription | null = null;
  private detachObserver: (() => void) | null = null;
  private detachLocal: (() => void) | null = null;
  private stopped = false;
  private ready = false;

  private lastSeenRevision: number | null = null;
  private observedVersion: number | null = null;
  private lastLocalEditAt = 0;
  private lastPushAt = 0;
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private pushInFlight = false;
  private pushAgain = false;
  /** Words of two devices wait to be put together, so neither copy may go out alone. */
  private isMerging = false;

  private deferredRemote: AgentDraft | null = null;
  private imageTries = 0;
  private guardTimer: ReturnType<typeof setTimeout> | null = null;
  private applyChain: Promise<void> = Promise.resolve();

  private readonly uploading = new Set<string>();
  private readonly failedUploads = new Set<string>();
  private readonly fetchedImages = new Map<string, AttachmentMetadata>();

  constructor(options: AgentDraftSyncOptions) {
    this.agentId = options.agentId;
    this.client = options.client;
    this.local = options.local;
    this.media = options.media;
    this.onHistory = options.onHistory;
    this.now = options.now ?? Date.now;
  }

  start(): void {
    this.observedVersion = this.local.read()?.version ?? null;
    this.detachLocal = this.local.subscribe(() => this.handleLocalChange());
    const subscription = this.client.observeAgentDraft(this.agentId);
    this.subscription = subscription;
    this.detachObserver = subscription.subscribe({
      // Also fires after every reconnect, which is when offline edits go out.
      snapshot: (response) => this.reconcile(response.state),
      update: (message) => {
        if (message.type !== "agent.draft.update" || message.payload.agentId !== this.agentId) {
          return;
        }
        if (message.payload.history) this.onHistory(message.payload.history);
        if (message.payload.draft) this.receiveRemote(message.payload.draft);
      },
      error: (error) => console.warn("[DraftSync] Draft subscription failed", error),
    });
    this.ensureImageUploads();
  }

  /** Stops all work. A pending push goes out now so other devices see the last keystrokes. */
  stop(): void {
    if (this.stopped) return;
    const hadPendingPush = this.pushTimer !== null || this.pushAgain;
    this.clearTimers();
    this.detachLocal?.();
    this.detachObserver?.();
    void this.subscription
      ?.release()
      .catch((error) => console.warn("[DraftSync] Failed to release draft subscription", error));
    if (hadPendingPush && this.ready) void this.push();
    this.stopped = true;
  }

  async restore(snapshotId: string): Promise<void> {
    const result = await this.client.restoreAgentDraft(this.agentId, snapshotId);
    if (!result.state) return;
    this.onHistory(result.state.history);
    if (result.state.draft) this.receiveRemote(result.state.draft, { force: true });
  }

  private clearTimers(): void {
    clearTimeout(this.pushTimer ?? undefined);
    clearTimeout(this.guardTimer ?? undefined);
    this.pushTimer = null;
    this.guardTimer = null;
  }

  private handleLocalChange(): void {
    const draft = this.local.read();
    const version = draft?.version ?? null;
    if (version === this.observedVersion) return;
    this.observedVersion = version;
    if (!draft || draft.synced) return;
    this.lastLocalEditAt = this.now();
    this.schedulePush();
    this.ensureImageUploads();
  }

  private reconcile(state: AgentDraftState | null): void {
    if (this.stopped || !state) return;
    this.ready = true;
    this.onHistory(state.history);
    const local = this.local.read();
    const remote = state.draft;
    const localKey = localContentKey(contentOf(local));
    const remoteKey = remote ? draftContentKey(remote) : localContentKey(EMPTY_INPUT);
    if (localKey === remoteKey) {
      if (remote) this.lastSeenRevision = remote.revision;
      this.saveShared(localKey);
      if (local) this.local.markSynced(local.version);
      return;
    }
    if (!local || local.synced) {
      if (remote) this.receiveRemote(remote);
      return;
    }
    // Edits the daemon has not seen.
    if (remote && this.isSharedDraft(remoteKey)) {
      this.seeRevision(remote.revision);
    } else if (remote && this.isOtherDevicesWork(remote, local)) {
      this.isMerging = true;
      this.receiveRemote(remote);
      return;
    }
    if (this.hasUnsavedWords(local)) {
      const own = contentOf(local);
      this.keepWords(own, own, remote?.text ?? "");
    }
    // Otherwise the push names the last revision this device saw: if the daemon moved on meanwhile,
    // it competes on updatedAt and the loser is kept in the restore history.
    this.schedulePush();
  }

  /** After a reconnect: whether the box and the daemon's draft hold words of two devices. */
  private isOtherDevicesWork(remote: AgentDraft, local: LocalDraft): boolean {
    if (!this.hasUnsavedWords(local)) return false;
    // Not known what the daemon had before: an older draft there is most likely where his words
    // started from.
    return this.local.base.shared !== null || remote.updatedAt >= local.updatedAt;
  }

  /** The daemon's draft is one this device wrote or showed. */
  private isSharedDraft(remoteKey: string): boolean {
    const { shared, pushed } = this.local.base;
    return remoteKey === shared || pushed.some((draft) => draft.key === remoteKey);
  }

  private saveShared(contentKey: string): void {
    this.local.base.shared = contentKey;
    this.local.base.isPastShared = false;
  }

  private hasUnsavedWords(local: LocalDraft | null): local is LocalDraft {
    if (!local || local.synced) return false;
    const key = localContentKey(contentOf(local));
    const { shared, isPastShared } = this.local.base;
    return key !== EMPTY_KEY && (key !== shared || isPastShared);
  }

  private keepWords(own: DraftInput, shown: DraftInput, before: string): void {
    this.local.base.kept = {
      own,
      shown: { key: localContentKey(shown), text: shown.text },
      before,
      savedAt: this.now(),
    };
  }

  /** The words in the box that the other device's draft must not replace; null when it may. */
  private ownWords(local: LocalDraft | null, remote: AgentDraft): DraftInput | null {
    const { kept } = this.local.base;
    if (kept && kept.shown.key === localContentKey(contentOf(local))) {
      // He changed nothing since. Joining the joined text again would pile up half words.
      // A draft that waits to be joined was told apart when it came.
      if (!local?.synced || this.isMerging || !this.hasSeenKept(kept, remote.text)) return kept.own;
      // Sent, emptied or changed there: from here on that device's draft is the newer one.
      this.local.base.kept = null;
    }
    return this.hasUnsavedWords(local) ? contentOf(local) : null;
  }

  /** The other device showed the kept words before he wrote `text` there. */
  private hasSeenKept(kept: NonNullable<DraftBase["kept"]>, text: string): boolean {
    const age = this.now() - kept.savedAt;
    if (age <= JOIN_UNSEEN_MS) return false;
    return age > JOIN_SETTLE_MS || !goesOnFrom(text, kept.before, kept.shown.text);
  }

  private receiveRemote(remote: AgentDraft, options?: { force?: boolean }): void {
    this.applyChain = this.applyChain
      .then(() => this.applyRemote(remote, options?.force ?? false))
      .catch((error) => console.warn("[DraftSync] Failed to apply remote draft", error))
      .finally(() => {
        if (!this.isMerging || this.guardTimer) return;
        this.isMerging = false;
        this.schedulePush();
      });
  }

  private async applyRemote(remote: AgentDraft, force: boolean): Promise<void> {
    if (this.stopped) return;
    const local = this.local.read();
    if (this.settleRemote(remote, local, force)) return;
    const own = force ? null : this.ownWords(local, remote);
    const { attachments, isMissingImage } = await this.toLocalAttachments(
      remote.attachments,
      contentOf(local),
    );
    if (this.stopped) return;
    const current = this.local.read();
    if (!force && current?.version !== local?.version) {
      // The user typed while images downloaded; try again once they pause.
      this.defer(remote);
      return;
    }
    if (own && isMissingImage && this.imageTries < MAX_IMAGE_TRIES) {
      // The joined draft is saved back, and without the picture it would be gone for both.
      this.imageTries += 1;
      this.isMerging = true;
      this.defer(remote, IMAGE_RETRY_MS);
      return;
    }
    this.imageTries = 0;
    this.seeRevision(remote.revision);
    this.clearDeferred();
    if (own) {
      const theirs: DraftInput = { text: remote.text, attachments };
      const both = mergeDrafts(
        own,
        theirs,
        this.local.base.pushed.map((draft) => draft.text),
      );
      this.keepWords(own, both, remote.text);
      if (both !== theirs) {
        // Also when the box shows these words already: the daemon's draft lacks them, and only a new
        // version goes out.
        const isInBox = localContentKey(both) === localContentKey(contentOf(current));
        if (!isInBox || current?.synced) this.local.replace(both);
        this.saveShared(draftContentKey(remote));
        this.schedulePush();
        return;
      }
    }
    // Images still uploading from this device stay in its draft.
    const pending = contentOf(current).attachments.filter(isPendingImage);
    this.saveShared(draftContentKey(remote));
    this.local.apply(
      { text: remote.text, attachments: [...attachments, ...pending] },
      remote.updatedAt,
    );
    this.observedVersion = this.local.read()?.version ?? null;
    if (pending.length > 0) this.schedulePush();
  }

  /** Handles a remote draft that needs no local write. Returns false when it must be applied. */
  private settleRemote(remote: AgentDraft, local: LocalDraft | null, force: boolean): boolean {
    // Words that wait to be joined count, also when a push of this device passed them on the way.
    const isOld = this.lastSeenRevision !== null && remote.revision <= this.lastSeenRevision;
    if (!force && isOld && !this.isMerging) return true;
    const remoteKey = draftContentKey(remote);
    if (remoteKey === localContentKey(contentOf(local))) {
      this.seeRevision(remote.revision);
      this.saveShared(remoteKey);
      if (local) this.local.markSynced(local.version);
      return true;
    }
    if (force) return false;
    if (this.isSharedDraft(remoteKey) && local && !local.synced) {
      // Our own earlier push coming back after the user typed on, sent or emptied the box.
      this.seeRevision(remote.revision);
      this.schedulePush();
      return true;
    }
    if (this.now() - this.lastLocalEditAt < DRAFT_TYPING_GUARD_MS) {
      if (this.local.base.kept && this.ownWords(local, remote)) this.isMerging = true;
      this.defer(remote);
      return true;
    }
    return false;
  }

  private seeRevision(revision: number): void {
    this.lastSeenRevision = Math.max(this.lastSeenRevision ?? 0, revision);
  }

  private defer(remote: AgentDraft, minDelayMs = 0): void {
    if (!this.deferredRemote || remote.revision >= this.deferredRemote.revision) {
      this.deferredRemote = remote;
    }
    if (this.guardTimer) return;
    const delay = Math.max(minDelayMs, this.lastLocalEditAt + DRAFT_TYPING_GUARD_MS - this.now());
    this.guardTimer = setTimeout(() => {
      this.guardTimer = null;
      const deferred = this.deferredRemote;
      if (deferred) this.receiveRemote(deferred);
    }, delay);
  }

  private clearDeferred(): void {
    clearTimeout(this.guardTimer ?? undefined);
    this.guardTimer = null;
    this.deferredRemote = null;
  }

  private async toLocalAttachments(
    wire: AgentDraftAttachment[],
    local: DraftInput,
  ): Promise<{ attachments: UserComposerAttachment[]; isMissingImage: boolean }> {
    const localImages = new Map<string, AttachmentMetadata>();
    for (const attachment of local.attachments) {
      if (attachment.kind === "image" && attachment.metadata.uploadId) {
        localImages.set(attachment.metadata.uploadId, attachment.metadata);
      }
    }
    const result: UserComposerAttachment[] = [];
    let isMissingImage = false;
    for (const entry of wire) {
      if (entry.kind === "image") {
        const image = WireImageSchema.safeParse(entry.value);
        if (!entry.uploadId || !image.success) continue;
        const metadata =
          localImages.get(entry.uploadId) ?? (await this.fetchImage(entry.uploadId, image.data));
        if (metadata) result.push({ kind: "image", metadata });
        else isMissingImage = true;
        continue;
      }
      const parsed = UserComposerAttachmentSchema.safeParse(entry.value);
      if (parsed.success && parsed.data.kind !== "image") result.push(parsed.data);
    }
    return { attachments: result, isMissingImage };
  }

  private async fetchImage(
    uploadId: string,
    image: z.infer<typeof WireImageSchema>,
  ): Promise<AttachmentMetadata | null> {
    const cached = this.fetchedImages.get(uploadId);
    if (cached) return cached;
    try {
      const upload = await this.client.getAgentDraftUpload(this.agentId, uploadId);
      const saved = await this.media.saveImage({
        base64: upload.data,
        mimeType: image.mimeType,
        fileName: image.fileName,
      });
      const metadata = { ...saved, uploadId };
      this.fetchedImages.set(uploadId, metadata);
      return metadata;
    } catch (error) {
      console.warn("[DraftSync] Failed to fetch a draft image", error);
      return null;
    }
  }

  private schedulePush(): void {
    if (this.stopped) return;
    if (this.pushInFlight) {
      this.pushAgain = true;
      return;
    }
    if (this.pushTimer) return;
    const delay = Math.max(0, this.lastPushAt + DRAFT_PUSH_INTERVAL_MS - this.now());
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      void this.push();
    }, delay);
  }

  private async push(): Promise<void> {
    if (!this.ready) return;
    const local = this.local.read();
    if (!local || local.synced || this.isMerging) return;
    const input = contentOf(local);
    const attachments = toWireAttachments(input.attachments);
    const key = draftContentKey({ text: input.text, attachments });
    const { base } = this.local;
    const pushed = { key, text: input.text };
    base.pushed = [pushed, ...base.pushed].slice(0, RECENT_PUSH_LIMIT);
    const forgetPush = () => {
      base.pushed = base.pushed.filter((draft) => draft !== pushed);
    };
    if (key !== base.shared) base.isPastShared = true;
    this.pushInFlight = true;
    this.lastPushAt = this.now();
    try {
      const result = await this.client.setAgentDraft({
        agentId: this.agentId,
        text: input.text,
        attachments,
        updatedAt: local.updatedAt,
        baseRevision: this.lastSeenRevision,
        // COMPAT(draftSentReason): older fork daemons keep sent file uploads only on "sent"; remove after 2027-02-01.
        reason: local.lifecycle === "sent" ? "sent" : "edit",
      });
      const state = result.state;
      if (state) this.onHistory(state.history);
      if (result.accepted && state?.draft) {
        this.seeRevision(state.draft.revision);
        this.saveShared(key);
        if (base.kept?.shown.key === key) base.kept.savedAt = this.now();
        if (!input.attachments.some(isPendingImage)) this.local.markSynced(local.version);
      } else if (state?.draft) {
        // A newer draft won; this one went to the restore history.
        forgetPush();
        this.receiveRemote(state.draft);
      }
    } catch (error) {
      // Offline or the host refused. The draft stays unsynced and goes out on the next snapshot.
      const neverLeft = error instanceof DaemonConnectionError && !isUnknownDeliveryOutcome(error);
      if (neverLeft) forgetPush();
      console.warn("[DraftSync] Failed to push draft", error);
    } finally {
      this.pushInFlight = false;
      if (this.pushAgain) {
        this.pushAgain = false;
        this.schedulePush();
      }
    }
  }

  private ensureImageUploads(): void {
    if (this.stopped) return;
    for (const attachment of contentOf(this.local.read()).attachments) {
      if (!isPendingImage(attachment)) continue;
      const { metadata } = attachment;
      if (this.uploading.has(metadata.id) || this.failedUploads.has(metadata.id)) continue;
      if ((metadata.byteSize ?? 0) > MAX_SYNCED_IMAGE_BYTES) continue;
      this.uploading.add(metadata.id);
      void this.uploadImage(metadata).finally(() => this.uploading.delete(metadata.id));
    }
  }

  private async uploadImage(metadata: AttachmentMetadata): Promise<void> {
    try {
      const bytes = await this.media.readImageBytes(metadata);
      if (bytes.byteLength > MAX_SYNCED_IMAGE_BYTES) {
        this.failedUploads.add(metadata.id);
        return;
      }
      const response = await this.client.uploadFile({
        fileName: metadata.fileName ?? `image-${metadata.id}`,
        mimeType: metadata.mimeType,
        bytes,
      });
      if (!response.file) throw new Error(response.error ?? "Upload failed.");
      if (this.stopped) return;
      this.local.setImageUploadId(metadata.id, response.file.id);
    } catch (error) {
      this.failedUploads.add(metadata.id);
      console.warn("[DraftSync] Failed to upload a draft image", error);
    }
  }
}
