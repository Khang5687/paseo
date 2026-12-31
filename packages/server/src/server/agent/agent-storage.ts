import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { z } from "zod";
import type { Logger } from "pino";
import type { JsonValue } from "@getpaseo/protocol/agent-types";

import { DatabaseClosedError, type DaemonDatabase } from "../database/index.js";
import { moveToBackup } from "../file-backup.js";
import {
  AgentAttachmentSchema,
  AgentFeatureSchema,
  AgentMetricSchema,
  AgentOptionControlSchema,
  AgentElsewhereQuestionSchema,
  AgentOpenQuestionSchema,
  AgentOwnerTodoSchema,
  AgentTodoRunResultSchema,
  AgentStatusSchema,
} from "../messages.js";
import { AgentRunTellSchema } from "@getpaseo/protocol/run-tells/schemas";
import { toStoredAgentRecord } from "./agent-projections.js";
import { importLegacyAgentRecords } from "./agent-storage-legacy.js";
import {
  AgentStorageTable,
  agentStorageSchema,
  encodeAgentRecord,
  isMidTurn,
  type ImportHoldings,
  providerSessionHandles,
  type AgentHead,
  type AgentSearchMessages,
  type AgentOrderBatch,
  type AgentOrderQuery,
} from "./agent-storage-table.js";
import { toAgentRow, type AgentRow } from "./agent-row.js";
import type { ManagedAgent } from "./agent-manager.js";
import {
  type AgentCapabilityFlags,
  type AgentMode,
  type AgentSessionConfig,
  type AgentSlashCommand,
} from "./agent-sdk-types.js";
import { AGENT_MODE_OBJECT_SCHEMA } from "./provider-catalog-cache.js";
import { AgentOwnerSchema, type DaemonAgentOwner } from "./agent-owner.js";
import { controlsFromFeatures } from "@getpaseo/protocol/option-controls";
import { foldFeatureValues } from "./option-controls.js";
import { AgentOwnerDraftSchema } from "@getpaseo/protocol/hidden-chats/schemas";

const SERIALIZABLE_CONFIG_SCHEMA = z
  .object({
    modeId: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    thinkingOptionId: z.string().nullable().optional(),
    // COMPAT(featureValues): added in v0.15.0, remove after 2027-05-01. Read-only; folded on parse.
    featureValues: z.record(z.string(), z.unknown()).nullable().optional(),
    providerOptions: z.record(z.string(), z.unknown()).nullable().optional(),
    toolPolicy: z
      .object({
        preapproved: z.array(
          z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("mcp"), server: z.string(), tool: z.string() }).strict(),
            z.object({ kind: z.literal("tool"), name: z.string() }).strict(),
          ]),
        ),
        unmatched: z.enum(["ask", "deny"]).optional(),
        denyMessage: z.string().optional(),
      })
      .strict()
      .nullable()
      .optional(),
    systemPrompt: z.string().nullable().optional(),
    mcpServers: z.record(z.string(), z.any()).nullable().optional(),
  })
  .nullable()
  .optional();

const PERSISTENCE_HANDLE_OBJECT_SCHEMA = z.object({
  provider: z.string(),
  sessionId: z.string(),
  nativeHandle: z.any().optional(),
  metadata: z.record(z.string(), z.any()).optional(),
});

const STORED_CAPABILITY_FLAGS_SCHEMA: z.ZodType<AgentCapabilityFlags> = z
  .object({
    supportsStreaming: z.boolean(),
    supportsSessionPersistence: z.boolean(),
    supportsSessionListing: z.boolean().optional(),
    supportsDynamicModes: z.boolean(),
    supportsMcpServers: z.boolean(),
    supportsHttpMcpServers: z.boolean().optional(),
    supportsNativePaseoTools: z.boolean().optional(),
    supportsAppendSystemPrompt: z.boolean().optional(),
    supportsReasoningStream: z.boolean(),
    supportsToolInvocations: z.boolean(),
    supportsRewindConversation: z.boolean().optional(),
    supportsRewindFiles: z.boolean().optional(),
    supportsRewindBoth: z.boolean().optional(),
  })
  .catchall(z.boolean().optional());

const STORED_AGENT_MODE_SCHEMA: z.ZodType<AgentMode> = AGENT_MODE_OBJECT_SCHEMA;

const STORED_AGENT_SLASH_COMMAND_SCHEMA: z.ZodType<AgentSlashCommand> = z.object({
  name: z.string(),
  description: z.string(),
  argumentHint: z.string(),
  kind: z.enum(["command", "skill"]).optional().catch("command"),
});

const PERSISTENCE_HANDLE_SCHEMA = PERSISTENCE_HANDLE_OBJECT_SCHEMA.nullable().optional();

const STORED_DRAFT_ATTACHMENT_SCHEMA = z.object({
  kind: z.string(),
  uploadId: z.string().optional(),
  value: z.unknown(),
});

const STORED_DRAFT_SCHEMA = z.object({
  text: z.string(),
  attachments: z.array(STORED_DRAFT_ATTACHMENT_SCHEMA),
  revision: z.number().int().nonnegative(),
  updatedAt: z.number(),
  updatedBy: z.string(),
});

const STORED_DRAFT_SNAPSHOT_SCHEMA = z.object({
  id: z.string(),
  createdAt: z.number(),
  text: z.string(),
  attachments: z.array(STORED_DRAFT_ATTACHMENT_SCHEMA),
});

const RAW_STORED_AGENT_SCHEMA = z.object({
  id: z.string(),
  provider: z.string(),
  cwd: z.string(),
  workspaceId: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastActivityAt: z.string().optional(),
  lastUserMessageAt: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  labels: z.record(z.string(), z.string()).default({}),
  metadata: z.record(z.string(), z.custom<JsonValue>()).default({}),
  lastStatus: AgentStatusSchema.default("closed"),
  resumeOnStartup: z.boolean().optional(),
  /** The daemon shut down mid-turn; the next start tells the owner unless it resumes the turn. */
  stoppedByRestart: z.boolean().optional(),
  lastModeId: z.string().nullable().optional(),
  config: SERIALIZABLE_CONFIG_SCHEMA,
  launchEnv: z.record(z.string(), z.string()).optional(),
  runtimeInfo: z
    .object({
      provider: z.string(),
      sessionId: z.string().nullable(),
      model: z.string().nullable().optional(),
      thinkingOptionId: z.string().nullable().optional(),
      modeId: z.string().nullable().optional(),
      extra: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  controls: z.array(AgentOptionControlSchema).optional(),
  // COMPAT(featureValues): added in v0.15.0, remove after 2027-05-01. Read-only; becomes controls.
  features: z.array(AgentFeatureSchema).optional(),
  lastCapabilities: STORED_CAPABILITY_FLAGS_SCHEMA.optional().catch(undefined),
  lastAvailableModes: z.array(STORED_AGENT_MODE_SCHEMA).optional().catch(undefined),
  lastCommands: z.array(STORED_AGENT_SLASH_COMMAND_SCHEMA).nullable().optional().catch(undefined),
  persistence: PERSISTENCE_HANDLE_SCHEMA,
  previousSessions: z.array(PERSISTENCE_HANDLE_OBJECT_SCHEMA).optional(),
  sessionMetrics: z.array(AgentMetricSchema).optional(),
  lastError: z.string().nullable().optional(),
  lastSettledTurnId: z.string().nullable().optional(),
  requiresAttention: z.boolean().optional(),
  attentionReason: z.enum(["finished", "error", "permission"]).nullable().optional(),
  attentionTimestamp: z.string().nullable().optional(),
  awaitingAnswer: z.boolean().optional(),
  internal: z.boolean().optional(),
  openQuestions: z.array(AgentOpenQuestionSchema).optional(),
  // Fork (docs/questions.md): questions this chat asked that another chat had open.
  elsewhereQuestions: z
    .array(AgentElsewhereQuestionSchema.extend({ waiting: AgentOpenQuestionSchema.optional() }))
    .optional(),
  ownerTodos: z.array(AgentOwnerTodoSchema).optional(),
  // Normalized words of to-dos the owner ticked off (owner-todos.ts); absent = none.
  ownerTodosDone: z.array(z.string()).optional(),
  // Fork (docs/owner-todos.md): finished to-do Runs waiting for the owner's next message.
  runResults: z.array(AgentTodoRunResultSchema).optional(),
  // Fork (docs/run-tells.md): the Run boxes' "Tell the agent when it ends" switches.
  runTells: z.array(AgentRunTellSchema).optional(),
  // Fork (docs/pause.md): when the owner paused the chat; nothing new starts until a message of
  // theirs or Resume. Absent = not paused. `pausedBy`: the main agent whose hold paused it, itself
  // or one above it; absent for a chat paused on its own.
  pausedAt: z.string().optional(),
  // The turn that was running is a `/compact`, so there is no work to resume after a restart. It
  // belongs to that turn and not to the chat, so a chat that opens again drops it.
  compactTurn: z.boolean().optional(),
  pausedBy: z.string().optional(),
  // Fork (docs/hidden-chats.md): hidden from every agent; absent = visible. Drafts hidden chats
  // left for the owner to send here, oldest first; absent = none.
  hiddenFromAgents: z.boolean().optional(),
  ownerDrafts: z.array(AgentOwnerDraftSchema).optional(),
  background: z.boolean().optional(),
  archivedAt: z.string().nullable().optional(),
  /** Queued message IDs cleared by an archive whose durable store removal is not yet confirmed. */
  archivedQueueIds: z.array(z.string().min(1)).optional(),
  owner: AgentOwnerSchema.optional(),
  // Truncated copies of the first user message and latest assistant message. The daemon
  // does not persist timelines, so search_agents reads these once the agent is unloaded.
  firstUserMessage: z.string().nullable().optional(),
  lastAssistantMessage: z.string().nullable().optional(),
  // The unsent composer draft and its restore history. Only AgentDraftService
  // writes these (see mutateDraft); every other write keeps the stored value.
  draft: STORED_DRAFT_SCHEMA.optional(),
  draftHistory: z.array(STORED_DRAFT_SNAPSHOT_SCHEMA).optional(),
});

export type SerializableAgentConfig = Pick<
  AgentSessionConfig,
  | "modeId"
  | "model"
  | "thinkingOptionId"
  | "providerOptions"
  | "toolPolicy"
  | "systemPrompt"
  | "mcpServers"
>;

type RawStoredAgentRecord = z.infer<typeof RAW_STORED_AGENT_SCHEMA>;
type RawStoredAgentConfig = NonNullable<RawStoredAgentRecord["config"]>;

/** Records carry `providerOptions` and `controls` only; legacy fields are folded when read. */
export type StoredAgentRecord = Omit<RawStoredAgentRecord, "config" | "features"> & {
  config?: Omit<RawStoredAgentConfig, "featureValues"> | null;
};
export type StoredAgentDraft = z.infer<typeof STORED_DRAFT_SCHEMA>;
export type StoredAgentDraftSnapshot = z.infer<typeof STORED_DRAFT_SNAPSHOT_SCHEMA>;
export type StoredAgentDraftFields = Pick<StoredAgentRecord, "draft" | "draftHistory">;

// COMPAT(daemonOwnedToolPolicy): added in v0.21.0, remove after 2027-06-08.
// A daemon-owned agent stored without `unmatched` was refused everything it had not been granted.
function foldDaemonOwnedToolPolicy(record: RawStoredAgentRecord): RawStoredAgentRecord["config"] {
  const { config, owner } = record;
  if (owner?.kind !== "daemon" || config?.toolPolicy?.unmatched) return config;
  return {
    ...config,
    toolPolicy: { preapproved: [], ...config?.toolPolicy, unmatched: "deny" },
  };
}

// COMPAT(featureValues): added in v0.15.0, remove after 2027-05-01.
function foldLegacyRecordFields(record: RawStoredAgentRecord): StoredAgentRecord {
  const { features, config: _config, controls, ...rest } = record;
  const config = foldDaemonOwnedToolPolicy(record);
  return {
    ...rest,
    ...(config ? { config: foldFeatureValues(config) } : { config }),
    ...((controls ?? features) ? { controls: controls ?? controlsFromFeatures(features) } : {}),
  };
}

const STORED_AGENT_SCHEMA = RAW_STORED_AGENT_SCHEMA.transform(foldLegacyRecordFields);

export { agentStorageSchema, isMidTurn, providerSessionHandles };
export type {
  AgentHead,
  AgentListRow,
  AgentOrderKey,
  AgentOrderPosition,
  AgentOrderQuery,
} from "./agent-storage-table.js";
export type { AgentRow } from "./agent-row.js";

export function parseStoredAgentRecord(value: unknown): StoredAgentRecord {
  return STORED_AGENT_SCHEMA.parse(value);
}

// COMPAT(forkQueueImport): added with the move to upstream's message queue, remove after
// 2027-06-01. Fork daemons kept each chat's queue on its agent record; the daemon reads it once at
// startup, moves it into the message queue (importForkQueuedMessages) and rewrites the record.
const FORK_QUEUED_MESSAGE_SCHEMA = z.object({
  id: z.string(),
  text: z.string(),
  createdAt: z.string(),
  images: z.array(z.object({ data: z.string(), mimeType: z.string() })),
  attachments: z.array(AgentAttachmentSchema),
});
const FORK_QUEUE_SCHEMA = z.object({
  queuedMessages: z.array(FORK_QUEUED_MESSAGE_SCHEMA).optional(),
  queuePaused: z.boolean().optional(),
});
export type ForkQueuedMessage = z.infer<typeof FORK_QUEUED_MESSAGE_SCHEMA>;
export interface ForkQueue {
  messages: ForkQueuedMessage[];
  paused: boolean;
}

function readForkQueue(value: unknown): ForkQueue | null {
  const parsed = FORK_QUEUE_SCHEMA.safeParse(value);
  if (!parsed.success || !parsed.data.queuedMessages?.length) return null;
  return { messages: parsed.data.queuedMessages, paused: parsed.data.queuePaused === true };
}

const SEARCHABLE_MESSAGE_MAX_CHARS = 2000;

/** The stored form of firstUserMessage/lastAssistantMessage. */
export function toSearchableMessage(text: string | null | undefined): string | null {
  const trimmed = text?.trim();
  if (!trimmed) return null;
  return trimmed.length > SEARCHABLE_MESSAGE_MAX_CHARS
    ? trimmed.slice(0, SEARCHABLE_MESSAGE_MAX_CHARS)
    : trimmed;
}

type SearchableMessages = Pick<StoredAgentRecord, "firstUserMessage" | "lastAssistantMessage">;

/**
 * The first user message is sticky: an agent reloaded without its history would otherwise
 * replace it with the first prompt sent after the reload. The latest reply always wins.
 */
function mergeSearchableMessages(
  existing: SearchableMessages | null,
  next: SearchableMessages | undefined,
): SearchableMessages {
  const firstUserMessage = existing?.firstUserMessage ?? next?.firstUserMessage ?? null;
  const lastAssistantMessage = next?.lastAssistantMessage ?? existing?.lastAssistantMessage ?? null;
  return {
    ...(firstUserMessage !== null ? { firstUserMessage } : {}),
    ...(lastAssistantMessage !== null ? { lastAssistantMessage } : {}),
  };
}

type StoredPersistenceHandle = z.infer<typeof PERSISTENCE_HANDLE_OBJECT_SCHEMA>;

/** Appends a prior persistence handle to `previousSessions`, deduplicating by provider + id. */
export function appendUniquePreviousSession(
  previousSessions: readonly StoredPersistenceHandle[] | undefined,
  handle: StoredPersistenceHandle | null | undefined,
): StoredPersistenceHandle[] | undefined {
  const existing = previousSessions ? [...previousSessions] : [];
  if (!handle) return existing.length > 0 ? existing : undefined;
  const alreadyPresent = existing.some(
    (entry) =>
      entry.provider === handle.provider &&
      entry.sessionId === handle.sessionId &&
      entry.nativeHandle === handle.nativeHandle,
  );
  if (!alreadyPresent) existing.push(handle);
  return existing;
}

function resolveSnapshotFields(
  agent: ManagedAgent,
  existing: StoredAgentRecord | null | undefined,
  overrides: {
    hasTitleOverride: boolean;
    hasInternalOverride: boolean;
    options?: { title?: string | null; internal?: boolean };
  },
) {
  const title = overrides.hasTitleOverride
    ? (overrides.options?.title ?? null)
    : (existing?.title ?? null);
  const internal = overrides.hasInternalOverride
    ? overrides.options?.internal
    : (agent.internal ?? existing?.internal);
  return { title, createdAt: existing?.createdAt, internal };
}

/** Fields a live agent does not hold, so a snapshot write keeps them from the stored record. */
function carryStoredOnlyFields(record: StoredAgentRecord, existing: StoredAgentRecord): void {
  if (existing.archivedAt !== undefined) {
    record.archivedAt = existing.archivedAt;
  }
  if (existing.archivedQueueIds?.length) {
    record.archivedQueueIds = [...existing.archivedQueueIds];
  }
  if (existing.background) {
    record.background = true;
  }
}

/** Drops persisted session truth (`lastCapabilities`, `lastAvailableModes`, `lastCommands`). */
export function clearPersistedSessionTruth(record: StoredAgentRecord): StoredAgentRecord {
  const {
    lastCapabilities: _lastCapabilities,
    lastAvailableModes: _lastAvailableModes,
    lastCommands: _lastCommands,
    ...rest
  } = record;
  return rest;
}

function preserveSameProviderSessionTruth(
  record: StoredAgentRecord,
  existing: StoredAgentRecord | null | undefined,
): void {
  if (!existing || existing.provider !== record.provider) return;
  if (record.lastCapabilities === undefined && existing.lastCapabilities !== undefined) {
    record.lastCapabilities = existing.lastCapabilities;
  }
  if (record.lastAvailableModes === undefined && existing.lastAvailableModes !== undefined) {
    record.lastAvailableModes = existing.lastAvailableModes;
  }
  if (record.lastCommands === undefined && existing.lastCommands !== undefined) {
    record.lastCommands = existing.lastCommands;
  }
}

function mergeStoredAgentSnapshot(
  agent: ManagedAgent,
  existing: StoredAgentRecord | null | undefined,
  overrides: {
    hasTitleOverride: boolean;
    hasInternalOverride: boolean;
    hasPreviousSessionsOverride: boolean;
    options?: {
      title?: string | null;
      internal?: boolean;
      previousSessions?: StoredPersistenceHandle[];
      messages?: { firstUserMessage: string | null; lastAssistantMessage: string | null };
    };
  },
): StoredAgentRecord {
  const record = toStoredAgentRecord(agent, resolveSnapshotFields(agent, existing, overrides));
  preserveSameProviderSessionTruth(record, existing);
  if (existing) carryStoredOnlyFields(record, existing);
  if (!record.lastSettledTurnId && existing?.lastSettledTurnId) {
    record.lastSettledTurnId = existing.lastSettledTurnId;
  }
  const previousSessions = overrides.hasPreviousSessionsOverride
    ? overrides.options?.previousSessions
    : existing?.previousSessions;
  if (previousSessions && previousSessions.length > 0) {
    record.previousSessions = previousSessions;
  }
  Object.assign(record, mergeSearchableMessages(existing ?? null, overrides.options?.messages));
  const owed = !turnEnded(existing, agent.lifecycle);
  record.resumeOnStartup = Boolean(existing?.resumeOnStartup) && owed;
  if (existing?.stoppedByRestart && owed) record.stoppedByRestart = true;
  return record;
}

/** A turn that ends owes no resume. Opening a stored agent also reaches idle, without a turn. */
function turnEnded(
  existing: StoredAgentRecord | null | undefined,
  lifecycle: ManagedAgent["lifecycle"],
): boolean {
  return existing?.lastStatus === "running" && (lifecycle === "idle" || lifecycle === "error");
}

export interface AgentRecordChange {
  /** Null when the record is new. */
  previous: StoredAgentRecord | null;
  /** Null when the record was removed. */
  next: StoredAgentRecord | null;
}

export type AgentRecordChangeListener = (change: AgentRecordChange) => void;

export interface AgentStorageOptions {
  /** Opened with `agentStorageSchema`. The caller closes it. */
  database: DaemonDatabase;
}

/** Archived records decoded between two turns of the event loop. */
const ROW_BATCH_SIZE = 50;

/**
 * Agent records in SQLite. Unarchived records are held in memory. Of an archived one memory holds
 * its row, from the first list or search that includes it; the record is read when asked for.
 */
export class AgentStorage {
  private readonly recordChangeListeners = new Set<AgentRecordChangeListener>();
  private readonly pendingWrites = new Map<string, Promise<void>>();
  private readonly deleting = new Set<string>();
  /** Unarchived records. */
  private readonly active = new Map<string, StoredAgentRecord>();
  private readonly activeIdsByWorkspace = new Map<string, Set<string>>();
  /** The archived agents this daemon can read, all of them once `archivedRowsLoad` is done. */
  private readonly archivedRows = new Map<string, AgentRow>();
  private archivedRowsLoad: Promise<void> | null = null;
  /** Fork (docs/hidden-chats.md): ids of records hidden from agents, archived ones included. */
  private readonly hiddenIds = new Set<string>();
  // COMPAT(forkQueueImport): queues fork daemons left on agent records, until imported.
  private readonly forkQueues = new Map<string, ForkQueue>();
  private readonly database: DaemonDatabase;
  private table: AgentStorageTable | null = null;
  private loadPromise: Promise<AgentStorageTable> | null = null;
  private readonly logger: Logger;

  /** `baseDir` holds the JSON records that are imported on the first start with SQLite. */
  constructor(
    private readonly baseDir: string,
    logger: Logger,
    options: AgentStorageOptions,
  ) {
    this.logger = logger.child({ module: "agent", component: "agent-storage" });
    this.database = options.database;
  }

  async initialize(): Promise<void> {
    await this.load();
  }

  /**
   * Called after a record is stored or removed, once the cache holds the change. Runs on every
   * write, including each snapshot of a streaming agent, so a listener must stay cheap. A
   * listener that throws is logged and does not fail the write.
   */
  onRecordChange(listener: AgentRecordChangeListener): () => void {
    this.recordChangeListeners.add(listener);
    return () => {
      this.recordChangeListeners.delete(listener);
    };
  }

  private emitRecordChange(change: AgentRecordChange): void {
    for (const listener of Array.from(this.recordChangeListeners)) {
      try {
        listener(change);
      } catch (error) {
        const agentId = change.next?.id ?? change.previous?.id;
        this.logger.error({ err: error, agentId }, "Agent record change listener failed");
      }
    }
  }

  /** Reads every archived record. Prefer a narrower query. */
  async listAll(): Promise<StoredAgentRecord[]> {
    const table = await this.load();
    return this.preferCached(table.readAll());
  }

  async listActive(options?: { includeArchived?: boolean }): Promise<StoredAgentRecord[]> {
    if (options?.includeArchived) return this.listAll();
    await this.load();
    return Array.from(this.active.values());
  }

  /** What `listActive` and `listByWorkspaces` select, without reading archived records. */
  async listRows(options?: {
    workspaceIds?: Iterable<string>;
    includeArchived?: boolean;
  }): Promise<AgentRow[]> {
    const table = await this.load();
    if (options?.includeArchived) await this.loadArchivedRows(table);
    // No await from here: an agent archived in between would be in both lists.
    const selected = options?.workspaceIds && new Set(options.workspaceIds);
    const active = selected ? this.activeInWorkspaces(selected) : this.active.values();
    const rows = Array.from(active, toAgentRow);
    if (!options?.includeArchived) return rows;
    for (const row of this.archivedRows.values()) {
      if (!selected || selected.has(row.workspaceId ?? "")) rows.push(row);
    }
    return rows;
  }

  private loadArchivedRows(table: AgentStorageTable): Promise<void> {
    // A failed load is retried by the next caller.
    this.archivedRowsLoad ??= this.readArchivedRows(table).catch((error) => {
      this.archivedRowsLoad = null;
      throw error;
    });
    return this.archivedRowsLoad;
  }

  /** Decodes each archived record once, a few at a time. Writes in between keep their rows current. */
  private async readArchivedRows(table: AgentStorageTable): Promise<void> {
    const ids = table.readArchivedIds();
    for (let start = 0; start < ids.length; start += ROW_BATCH_SIZE) {
      await yieldToEventLoop();
      for (const record of table.readArchived(ids.slice(start, start + ROW_BATCH_SIZE))) {
        this.archivedRows.set(record.id, toAgentRow(record));
      }
    }
  }

  /** Read synchronously, for a caller that already listed the agent. */
  peek(agentId: string): StoredAgentRecord | null {
    return this.table && this.read(this.table, agentId);
  }

  async readSearchableMessages(
    agentIds: readonly string[],
  ): Promise<ReadonlyMap<string, AgentSearchMessages>> {
    const table = await this.load();
    return table.readSearchableMessages(agentIds);
  }

  /** A batch of agents in order, without reading their records. `get` reads one. */
  async listOrdered(query: AgentOrderQuery): Promise<AgentOrderBatch> {
    const table = await this.load();
    return table.readOrdered(query);
  }

  /** The records one archive put away; a cascade gives them all the same time. */
  async listArchivedAt(archivedAt: string): Promise<StoredAgentRecord[]> {
    const table = await this.load();
    return this.preferCached(table.readArchivedAt(archivedAt));
  }

  /** Archived records that still say a turn was under way, for startup to close. */
  async listArchivedMidTurn(): Promise<StoredAgentRecord[]> {
    const table = await this.load();
    return this.preferCached(table.readArchivedMidTurn());
  }

  async countAll(): Promise<number> {
    const table = await this.load();
    return table.count();
  }

  async listByWorkspaces(
    workspaceIds: Iterable<string>,
    options?: { includeArchived?: boolean },
  ): Promise<StoredAgentRecord[]> {
    const table = await this.load();
    const selected = Array.from(new Set(workspaceIds));
    if (options?.includeArchived) return this.preferCached(table.readByWorkspaces(selected));
    return this.activeInWorkspaces(selected);
  }

  private activeInWorkspaces(workspaceIds: Iterable<string>): StoredAgentRecord[] {
    return Array.from(workspaceIds).flatMap((workspaceId) =>
      Array.from(this.activeIdsByWorkspace.get(workspaceId) ?? [], (id) => this.active.get(id)!),
    );
  }

  /** The agents of `workspaceIds`, archived too, without reading their records. */
  async listHeadsByWorkspaces(workspaceIds: Iterable<string>): Promise<AgentHead[]> {
    const table = await this.load();
    return table.readHeadsByWorkspaces(Array.from(new Set(workspaceIds)));
  }

  async listByWorkspace(workspaceId: string): Promise<StoredAgentRecord[]> {
    return this.listByWorkspaces([workspaceId], { includeArchived: true });
  }

  /** Includes archived records, to give them a workspace. */
  async listWithoutWorkspaceId(): Promise<StoredAgentRecord[]> {
    const table = await this.load();
    return this.preferCached(table.readWithoutWorkspaceId());
  }

  async lastUserMessageAtByWorkspace(
    workspaceIds?: Iterable<string>,
    options?: { excludeAgentIds?: Iterable<string> },
  ): Promise<ReadonlyMap<string, string>> {
    const table = await this.load();
    return table.readLastUserMessageTimes({
      workspaceIds: workspaceIds && Array.from(workspaceIds),
      excludeAgentIds: Array.from(options?.excludeAgentIds ?? []),
    });
  }

  /**
   * Fork (docs/hidden-chats.md): the owner hid this chat from every agent. Synchronous, from the
   * loaded ids, so filters on hot paths stay cheap. False before the store has loaded.
   */
  isHiddenFromAgents(agentId: string): boolean {
    return this.hiddenIds.size > 0 && this.hiddenIds.has(agentId);
  }

  /** True when any chat is hidden; agent-facing filters skip all work otherwise. */
  hasHiddenChats(): boolean {
    return this.hiddenIds.size > 0;
  }

  private indexHidden(record: StoredAgentRecord): void {
    if (record.hiddenFromAgents) this.hiddenIds.add(record.id);
    else this.hiddenIds.delete(record.id);
  }

  /** The record's labels, read synchronously; undefined when unknown or not loaded. */
  peekLabels(agentId: string): Record<string, string> | undefined {
    return this.peek(agentId)?.labels;
  }

  async get(agentId: string): Promise<StoredAgentRecord | null> {
    const table = await this.load();
    return this.read(table, agentId);
  }

  /** `get` for several agents, by id: one query for those not in memory. */
  async getMany(agentIds: readonly string[]): Promise<Map<string, StoredAgentRecord>> {
    const table = await this.load();
    const records = new Map<string, StoredAgentRecord>();
    const unread: string[] = [];
    for (const agentId of agentIds) {
      const record = this.active.get(agentId);
      if (record) records.set(agentId, record);
      else unread.push(agentId);
    }
    if (unread.length === 0) return records;
    for (const record of table.getMany(unread)) records.set(record.id, record);
    return records;
  }

  /** A synchronous read, or undefined when the database is not loaded or has closed. */
  peekSync(agentId: string): StoredAgentRecord | null | undefined {
    if (!this.table) return undefined;
    try {
      return this.read(this.table, agentId);
    } catch (error) {
      if (error instanceof DatabaseClosedError) return undefined;
      throw error;
    }
  }

  async listByProviderSession(
    provider: string | readonly string[],
    providerHandleId: string,
    options?: { includePreviousSessions?: boolean },
  ): Promise<StoredAgentRecord[]> {
    const table = await this.load();
    return this.preferCached(
      table.readByProviderSession({
        providers: typeof provider === "string" ? [provider] : provider,
        sessionId: providerHandleId,
        includePreviousSessions: options?.includePreviousSessions === true,
      }),
    );
  }

  /**
   * The provider sessions stored agents keep out of the import picker, and which of `agentIds` it
   * offers again.
   */
  async readImportHoldings(agentIds: readonly string[]): Promise<ImportHoldings> {
    const table = await this.load();
    return table.readImportHoldings(agentIds);
  }

  /** Ids of agents that are not internal and start with `prefix`. */
  async listIdsByPrefix(prefix: string, options?: { ignoreCase?: boolean }): Promise<string[]> {
    const table = await this.load();
    return table.readIdsByPrefix(prefix, { ignoreCase: options?.ignoreCase === true });
  }

  /** Ids of agents that are not internal and titled exactly `title`. */
  async listIdsByTitle(title: string): Promise<string[]> {
    const table = await this.load();
    return table.readIdsByTitle(title);
  }

  async findByDaemonExecution(owner: DaemonAgentOwner): Promise<StoredAgentRecord | null> {
    const table = await this.load();
    const record = table.readByDaemonExecution(owner);
    return record && (this.active.get(record.id) ?? record);
  }

  async upsert(record: StoredAgentRecord): Promise<void> {
    await this.load();
    await this.queueRecordMutation(record.id, () => record);
  }

  /**
   * Replaces the draft fields of a stored agent inside its write queue. Returns
   * null without writing when the agent has no record.
   */
  async mutateDraft<T>(
    agentId: string,
    mutate: (fields: StoredAgentDraftFields) => { fields: StoredAgentDraftFields; result: T },
  ): Promise<T | null> {
    await this.load();
    let result: T | null = null;
    await this.queueRecordMutation(
      agentId,
      (existing) => {
        if (!existing) return null;
        const next = mutate({ draft: existing.draft, draftHistory: existing.draftHistory });
        result = next.result;
        return withDraftFields(existing, next.fields);
      },
      { ownsDraft: true },
    );
    return result;
  }

  private queueRecordMutation(
    agentId: string,
    mutate: (existing: StoredAgentRecord | null) => StoredAgentRecord | null,
    options?: { ownsDraft?: boolean },
  ): Promise<void> {
    const previous = this.waitForPendingWrite(agentId);
    const next = previous.then(async () => {
      if (this.deleting.has(agentId)) {
        return undefined;
      }

      const table = await this.load();
      const existing = this.read(table, agentId);
      const mutated = mutate(existing);
      if (!mutated) return undefined;
      // Writers outside the draft service build records from older reads or
      // from the live agent; the draft they carry is stale, so keep the stored one.
      const record = options?.ownsDraft ? mutated : withDraftFields(mutated, existing ?? {});
      this.writeRecord(table, record, existing);
      return undefined;
    });

    const tracked = next.finally(() => {
      if (this.pendingWrites.get(agentId) === tracked) {
        this.pendingWrites.delete(agentId);
      }
    });

    this.pendingWrites.set(agentId, tracked);
    return tracked;
  }

  private writeRecord(
    table: AgentStorageTable,
    record: StoredAgentRecord,
    previous: StoredAgentRecord | null,
  ): void {
    // Cache what a later read of the database returns. The copy also keeps a caller that goes on
    // editing its record from editing the stored one. A record no read could parse, say from a
    // provider's stray value, is kept as written rather than failing the write.
    const copy: StoredAgentRecord = JSON.parse(encodeAgentRecord(record));
    const parsed = STORED_AGENT_SCHEMA.safeParse(copy).data;
    const next = parsed ?? copy;
    if (!table.writeIfChanged(next)) return;
    // Later reads of an archived record come from the database and skip one they cannot parse.
    if (parsed || !next.archivedAt) this.cacheRecord(next);
    else this.evictRecord(next.id);
    this.indexHidden(next);
    this.emitRecordChange({ previous, next });
  }

  beginDelete(agentId: string): void {
    this.deleting.add(agentId);
  }

  /** Ends a delete that did not happen; the agent's record takes writes again. */
  abandonDelete(agentId: string): void {
    this.deleting.delete(agentId);
  }

  async remove(agentId: string): Promise<void> {
    const table = await this.load();
    this.beginDelete(agentId);
    await this.waitForPendingWrite(agentId);
    const removed = this.read(table, agentId);
    table.delete(agentId);
    this.evictRecord(agentId);
    this.hiddenIds.delete(agentId);
    if (removed) this.emitRecordChange({ previous: removed, next: null });
  }

  async applySnapshot(
    agent: ManagedAgent,
    options?: {
      title?: string | null;
      internal?: boolean;
      messages?: { firstUserMessage: string | null; lastAssistantMessage: string | null };
      previousSessions?: StoredPersistenceHandle[];
    },
  ): Promise<void> {
    await this.load();
    const hasTitleOverride =
      options !== undefined && Object.prototype.hasOwnProperty.call(options, "title");
    const hasInternalOverride =
      options !== undefined && Object.prototype.hasOwnProperty.call(options, "internal");
    const hasPreviousSessionsOverride =
      options !== undefined && Object.prototype.hasOwnProperty.call(options, "previousSessions");
    await this.queueRecordMutation(agent.id, (existing) =>
      mergeStoredAgentSnapshot(agent, existing, {
        hasTitleOverride,
        hasInternalOverride,
        hasPreviousSessionsOverride,
        options,
      }),
    );
  }

  async setArchivedQueueIds(
    agentId: string,
    ids: readonly string[] | undefined,
    options?: { mode?: "replace" | "merge" | "remove" },
  ): Promise<void> {
    await this.load();
    const mode = options?.mode ?? "replace";
    await this.queueRecordMutation(agentId, (existing) => {
      if (!existing) return null;
      const prev = existing.archivedQueueIds ?? [];
      let next: string[];
      if (mode === "merge") {
        next = Array.from(new Set([...prev, ...(ids ?? [])]));
      } else if (mode === "remove") {
        const toRemove = new Set(ids ?? []);
        next = prev.filter((id) => !toRemove.has(id));
      } else {
        next = Array.from(new Set(ids ?? []));
      }
      if (prev.length === next.length && prev.every((id, index) => id === next[index])) {
        return null;
      }
      if (!next.length) {
        const { archivedQueueIds: _removed, ...rest } = existing;
        return rest;
      }
      return { ...existing, archivedQueueIds: next };
    });
  }

  async clearResumeOnStartup(agentId: string): Promise<void> {
    await this.load();
    await this.queueRecordMutation(agentId, (existing) =>
      existing?.resumeOnStartup ? { ...existing, resumeOnStartup: false } : null,
    );
  }

  async readDaemonRun(): Promise<string | null> {
    return (await this.load()).readDaemonRun();
  }

  async writeDaemonRun(run: string): Promise<void> {
    (await this.load()).writeDaemonRun(run);
  }

  async setTitle(agentId: string, title: string): Promise<void> {
    await this.load();
    await this.queueRecordMutation(agentId, (existing) => {
      if (!existing) throw new Error(`Agent ${agentId} not found`);
      return { ...existing, title };
    });
  }

  async flush(): Promise<void> {
    await this.load().catch(() => undefined);
    const writes = Array.from(this.pendingWrites.values());
    await Promise.allSettled(writes);
  }

  private load(): Promise<AgentStorageTable> {
    if (this.table) return Promise.resolve(this.table);
    // A failed load is retried by the next caller.
    this.loadPromise ??= this.doLoad().finally(() => {
      this.loadPromise = null;
    });
    return this.loadPromise;
  }

  /** COMPAT(forkQueueImport): queues fork daemons left on agent records, by agent id. */
  async listForkQueues(): Promise<ReadonlyMap<string, ForkQueue>> {
    await this.load();
    return new Map(this.forkQueues);
  }

  /**
   * COMPAT(forkQueueImport): forgets a queue once imported. The record in SQLite never held it:
   * the JSON import keeps only the fields of the schema.
   */
  dropForkQueue(agentId: string): void {
    this.forkQueues.delete(agentId);
  }

  private async doLoad(): Promise<AgentStorageTable> {
    const table = new AgentStorageTable(this.database, (json, agentId) =>
      this.decodeRecord(json, agentId),
    );
    const imported =
      table.readLegacyImport() ??
      (await importLegacyAgentRecords({
        directory: this.baseDir,
        table,
        parse: (value) => {
          const record = parseStoredAgentRecord(value);
          const forkQueue = readForkQueue(value);
          if (forkQueue) this.forkQueues.set(record.id, forkQueue);
          return record;
        },
        logger: this.logger,
      }));
    if (imported.legacyDir === "pending") {
      try {
        this.database.flush();
        await moveToBackup(this.baseDir);
        table.markLegacyImport({ ...imported, legacyDir: "retired" });
      } catch (error) {
        // The database is authoritative from the import on; only the cleanup waits.
        this.logger.warn(
          { err: error },
          "Failed to rename the legacy agent directory; retrying on the next start",
        );
      }
    }
    for (const record of table.readActive()) this.cacheRecord(record);
    for (const agentId of table.readHiddenIds()) this.hiddenIds.add(agentId);
    this.table = table;
    return table;
  }

  private decodeRecord(json: string, agentId: string): StoredAgentRecord | null {
    try {
      return parseStoredAgentRecord(JSON.parse(json));
    } catch (error) {
      this.logger.error({ err: error, agentId }, "Skipping invalid agent record");
      return null;
    }
  }

  private read(table: AgentStorageTable, agentId: string): StoredAgentRecord | null {
    return this.active.get(agentId) ?? table.get(agentId);
  }

  private preferCached(records: StoredAgentRecord[]): StoredAgentRecord[] {
    return records.map((record) => this.active.get(record.id) ?? record);
  }

  private cacheRecord(record: StoredAgentRecord): void {
    this.evictRecord(record.id);
    if (record.archivedAt) {
      this.archivedRows.set(record.id, toAgentRow(record));
      return;
    }
    this.active.set(record.id, record);
    if (!record.workspaceId) return;
    const ids = this.activeIdsByWorkspace.get(record.workspaceId) ?? new Set<string>();
    ids.add(record.id);
    this.activeIdsByWorkspace.set(record.workspaceId, ids);
  }

  private evictRecord(agentId: string): void {
    const workspaceId = this.active.get(agentId)?.workspaceId;
    this.active.delete(agentId);
    this.archivedRows.delete(agentId);
    if (!workspaceId) return;
    const ids = this.activeIdsByWorkspace.get(workspaceId);
    ids?.delete(agentId);
    if (ids?.size === 0) this.activeIdsByWorkspace.delete(workspaceId);
  }

  /**
   * The caught tail of the agent's write queue: resolves once every write
   * queued so far has settled, absorbing any rejection so waiting never
   * fails just because an earlier write did. Callers that must observe their
   * own write's outcome await the promise queueRecordMutation returns.
   */
  private waitForPendingWrite(agentId: string): Promise<void> {
    return (this.pendingWrites.get(agentId) ?? Promise.resolve()).catch(() => undefined);
  }
}

function withDraftFields(
  record: StoredAgentRecord,
  fields: StoredAgentDraftFields,
): StoredAgentRecord {
  const { draft: _draft, draftHistory: _history, ...rest } = record;
  return {
    ...rest,
    ...(fields.draft ? { draft: fields.draft } : {}),
    ...(fields.draftHistory?.length ? { draftHistory: fields.draftHistory } : {}),
  };
}
