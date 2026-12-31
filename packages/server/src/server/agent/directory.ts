import { getAgentStatusPriority } from "@getpaseo/protocol/agent-state-bucket";
import { getParentAgentIdFromLabels, isDelegatedAgent } from "@getpaseo/protocol/agent-labels";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import {
  compareMatchClasses,
  textFieldsMatchClass,
  type MatchClass,
} from "@getpaseo/protocol/search/text-match";
import type { AgentSnapshotPayload, ProjectPlacementPayload } from "../messages.js";
import { CursorError, type DecodedCursor } from "../pagination/cursor.js";
import { SortablePager, type SortSpec } from "../pagination/sortable-pager.js";
import {
  isStoredAgentProviderAvailable,
  resolveStoredAgentUpdatedAt,
} from "../persistence-hooks.js";
import { expandUserPath, isSameOrDescendantPath } from "../path-utils.js";
import type { PersistedWorkspaceRecord, WorkspaceRegistry } from "../workspace-registry.js";
import type { AgentManager, ManagedAgent } from "./agent-manager.js";
import { projectStoredAttention, projectStoredStatus } from "./agent-projections.js";
import {
  AGENT_STATUS_SORT_ORDER,
  compareAgentListItems,
  resolveAgentListActivityTime,
  resolveEffectiveThinkingOptionId,
} from "./agent-projections.js";
import { toAgentRow, type AgentRow } from "./agent-row.js";
import type {
  AgentListRow,
  AgentOrderKey,
  AgentOrderPosition,
  AgentStorage,
  StoredAgentRecord,
} from "./agent-storage.js";
import {
  OWNER_VIEW,
  visibleLabels,
  withVisibleLinks,
  type AgentView,
} from "../hidden-chats/agent-view.js";

/**
 * Which background agents a discovery read admits. An agent is effectively background when
 * it or its workspace is background.
 * - `false`: none, the default for lists.
 * - `true`: all of them.
 * - `"workspaces"`: only agents in background workspaces.
 *   COMPAT(backgroundAgents): added in v0.15.0, remove after 2027-05-03 once client floor
 *   >= v0.15.0. Inclusive reads from sources without `background_agents` use it: older apps
 *   replicate inclusively and auto-open a tab for every root agent.
 */
export type BackgroundVisibility = boolean | "workspaces";

interface AgentDirectoryFilter {
  workspaceIds?: Iterable<string>;
  /** Include parent chains by ID for workspace root classification. */
  includeAncestors?: boolean;
  labels?: Record<string, string>;
  includeArchived?: boolean;
  includeBackground?: BackgroundVisibility;
  includeUnavailablePersisted?: boolean;
}

/** An agent in a listing, whose record may not have been read yet. */
export interface ListedAgent {
  readonly id: string;
  readonly workspaceId: string | undefined;
  readonly title: string | null | undefined;
  /** What the listing ordered it by. The record may have moved on by the time it is loaded. */
  sortValue(key: FetchAgentsSortKey): number | string;
  /** Null once the record is gone, undefined while it is unread. `AgentDirectory.load` reads it. */
  readonly payload?: AgentSnapshotPayload | null;
}

interface OrderedAgent extends ListedAgent {
  orderValue(key: AgentOrderKey): number;
}

const ORDER_KEYS: readonly AgentOrderKey[] = ["created_at", "updated_at", "archived_at"];
/** Rows read between two turns of the event loop once a page needs more than its first batch. */
const SCAN_BATCH_SIZE = 500;
/** Records read between two turns of the event loop while a page fills. */
const PAGE_BATCH_SIZE = 50;

/** When an agent sorts by a key the database can order by; `readOrdered` computes the same in SQL. */
function orderTime(
  agent: Pick<AgentListRow, "createdAt" | "updatedAt" | "lastActivityAt" | "archivedAt">,
  key: AgentOrderKey,
): number {
  if (key === "created_at") return Date.parse(agent.createdAt);
  if (key === "updated_at") return Date.parse(resolveStoredAgentUpdatedAt(agent));
  return agent.archivedAt ? Date.parse(agent.archivedAt) : 0;
}

/** A stored agent known by the columns a listing orders and filters by. */
class StoredRowAgent implements OrderedAgent {
  constructor(private readonly row: AgentListRow) {}
  get id() {
    return this.row.id;
  }
  get workspaceId() {
    return this.row.workspaceId;
  }
  get title() {
    return this.row.title;
  }
  orderValue(key: AgentOrderKey): number {
    return orderTime(this.row, key);
  }
  sortValue(key: FetchAgentsSortKey): number {
    if (key === "title" || key === "status_priority") {
      throw new Error(`The database does not order agents by ${key}`);
    }
    return this.orderValue(key);
  }
}

/** What lists filter, search and order an agent by. */
type ListedFacts = Pick<
  AgentSnapshotPayload,
  | "id"
  | "provider"
  | "cwd"
  | "workspaceId"
  | "title"
  | "model"
  | "runtimeInfo"
  | "effectiveThinkingOptionId"
  | "thinkingOptionId"
  | "status"
  | "labels"
  | "requiresAttention"
  | "attentionTimestamp"
  | "createdAt"
  | "updatedAt"
  | "lastUserMessageAt"
  | "archivedAt"
>;

function rowFacts(row: AgentRow): ListedFacts {
  return {
    id: row.id,
    provider: row.provider,
    cwd: row.cwd,
    workspaceId: row.workspaceId,
    title: row.title ?? null,
    model: row.model,
    effectiveThinkingOptionId: row.effectiveThinkingOptionId,
    status: row.lastStatus,
    labels: row.labels,
    ...projectStoredAttention(row),
    createdAt: row.createdAt,
    updatedAt: resolveStoredAgentUpdatedAt(row),
    lastUserMessageAt: row.lastUserMessageAt ?? null,
    archivedAt: row.archivedAt,
  };
}

/** A listed agent. A stored one is known by its row until its payload is asked for. */
class DirectoryCandidate implements OrderedAgent {
  private projected?: AgentSnapshotPayload | null;
  private rowFacts?: ListedFacts;
  constructor(
    private readonly source: AgentRow | AgentSnapshotPayload,
    private readonly project: (agentId: string) => AgentSnapshotPayload | null,
    /** The stored labels, with a parent the caller may not see. */
    private readonly storedLabels?: Record<string, string>,
  ) {}
  get id() {
    return this.source.id;
  }
  get workspaceId() {
    return this.source.workspaceId;
  }
  get archivedAt() {
    return this.source.archivedAt;
  }
  get facts(): ListedFacts {
    if (!("lastStatus" in this.source)) return this.source;
    return (this.rowFacts ??= rowFacts(this.source));
  }
  /** What a scan filters on: SQL reads the stored labels, so every order must. */
  get listingState() {
    const { status, archivedAt, labels } = this.facts;
    return { status, archivedAt, labels: this.storedLabels ?? labels ?? {} };
  }
  get title() {
    return this.source.title;
  }
  get payload(): AgentSnapshotPayload | null | undefined {
    return "lastStatus" in this.source ? this.projected : this.source;
  }
  orderValue(key: AgentOrderKey): number {
    return orderTime(this.source, key);
  }
  sortValue(key: FetchAgentsSortKey): number | string {
    return DirectoryCandidate.sortValue(this, key);
  }
  /** Null once the record is gone. */
  snapshot(): AgentSnapshotPayload | null {
    if (!("lastStatus" in this.source)) return this.source;
    if (this.projected === undefined) this.projected = this.project(this.source.id);
    return this.projected;
  }
  static sortValue(
    candidate: DirectoryCandidate | AgentSnapshotPayload,
    key: FetchAgentsSortKey,
  ): number | string {
    const row = candidate instanceof DirectoryCandidate ? candidate.source : candidate;
    switch (key) {
      case "status_priority":
        return snapshotPriority(
          "lastStatus" in row && candidate instanceof DirectoryCandidate
            ? projectStoredStatus(row, () => candidate.snapshot() ?? {})
            : (row as AgentSnapshotPayload),
        );
      case "title":
        return row.title?.toLocaleLowerCase() ?? "";
      case "created_at":
      case "updated_at":
      case "archived_at":
        return orderTime(row, key);
    }
  }
}
export type AgentDirectoryCandidate = DirectoryCandidate;

function snapshotPriority(
  agent: Pick<
    AgentSnapshotPayload,
    | "status"
    | "requiresAttention"
    | "attentionReason"
    | "pendingPermissions"
    | "backgroundWork"
    | "waitingOn"
    | "pausedBy"
  >,
) {
  return getAgentStatusPriority({
    onHold: Boolean(agent.pausedBy),
    status: agent.status,
    requiresAttention: agent.requiresAttention,
    attentionReason: agent.attentionReason,
    pendingPermissionCount: agent.pendingPermissions?.length ?? 0,
    backgroundWork: agent.backgroundWork,
    waitingOn: agent.waitingOn,
  });
}

interface DiscoverableAgent {
  workspaceId?: string;
  internal?: boolean;
  background?: boolean;
}

export const FETCH_AGENTS_SORT_KEYS = [
  "status_priority",
  "created_at",
  "updated_at",
  "title",
  "archived_at",
] as const;

export type FetchAgentsSortKey = (typeof FETCH_AGENTS_SORT_KEYS)[number];

export function createFetchAgentsPager() {
  return new SortablePager<ListedAgent | AgentSnapshotPayload, FetchAgentsSortKey>({
    validKeys: FETCH_AGENTS_SORT_KEYS,
    defaultSort: [{ key: "updated_at", direction: "desc" }],
    label: "fetch_agents",
    getId: (row) => row.id,
    getSortValue: (row, key) =>
      "sortValue" in row ? row.sortValue(key) : DirectoryCandidate.sortValue(row, key),
  });
}

function createOrderedAgentPager() {
  return new SortablePager<OrderedAgent, AgentOrderKey>({
    validKeys: ORDER_KEYS,
    defaultSort: [{ key: "updated_at", direction: "desc" }],
    label: "fetch_agents",
    getId: (agent) => agent.id,
    getSortValue: (agent, key) => agent.orderValue(key),
  });
}

/** The single key the database can order by, or null when it cannot. */
function databaseOrder(
  sort: readonly SortSpec<FetchAgentsSortKey>[],
): SortSpec<AgentOrderKey> | null {
  const [first] = sort;
  const key = ORDER_KEYS.find((candidate) => candidate === first?.key);
  return sort.length === 1 && first && key ? { key, direction: first.direction } : null;
}

/** What a scan yields, for live and stored agents and under every sort. */
export type ScanAgentsFilter = Omit<AgentDirectoryFilter, "workspaceIds" | "includeAncestors"> &
  Pick<QueryAgentsInput, "statuses" | "archivedOnly" | "excludeSubagents"> & {
    workspaceId?: string;
  };

export interface ScanAgentsInput {
  filter: ScanAgentsFilter;
  sort: readonly SortSpec<FetchAgentsSortKey>[];
  cursor: DecodedCursor<FetchAgentsSortKey> | null;
  /** Rows the first batch reads: enough for the page the caller is filling. */
  firstBatchSize: number;
}

export interface QueryAgentsInput {
  query?: string;
  order?: "updated_at" | "attention";
  workspaceId?: string;
  cwd?: string;
  statuses?: readonly AgentSnapshotPayload["status"][];
  labels?: Record<string, string>;
  projectKeys?: readonly string[];
  requiresAttention?: boolean;
  thinkingOptionId?: string | null;
  includeArchived?: boolean;
  /** Only archived agents; the caller also sets `includeArchived` so they are loaded. */
  archivedOnly?: boolean;
  /** Leave out agents labelled with a parent agent. */
  excludeSubagents?: boolean;
  includeBackground?: BackgroundVisibility;
  includeUnavailablePersisted?: boolean;
  activePlacementsByWorkspaceId?: ReadonlyMap<string, ProjectPlacementPayload | null> | null;
  requireProjectPlacement?: boolean;
  includeProjectless?: boolean;
  limit?: number;
  cursor?: string;
}

export interface QueryAgentsEntry {
  agent: AgentSnapshotPayload;
  project: ProjectPlacementPayload | null;
}

export interface QueryAgentsResult {
  entries: QueryAgentsEntry[];
  totalCount: number;
  hasMore: boolean;
  nextCursor: string | null;
}

const AGENT_MATCH_CLASS_CURSOR_ORDER: Record<MatchClass, number> = {
  word: 0,
  "inside-word": 1,
  scattered: 2,
};

interface AgentQueryCursor {
  mode: "agent_query";
  query: string;
  matchClassRank: number;
  recencyMs: number;
  id: string;
}

function encodeAgentQueryCursor(input: {
  query: string;
  matchClass: MatchClass;
  recencyMs: number;
  id: string;
}): string {
  const payload: AgentQueryCursor = {
    mode: "agent_query",
    query: input.query,
    matchClassRank: AGENT_MATCH_CLASS_CURSOR_ORDER[input.matchClass],
    recencyMs: input.recencyMs,
    id: input.id,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeAgentQueryCursor(token: string, query: string): AgentQueryCursor {
  const invalid = new CursorError("Invalid fetch_agents cursor");
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {
    throw invalid;
  }
  if (!parsed || typeof parsed !== "object") {
    throw invalid;
  }
  const candidate = parsed as Partial<AgentQueryCursor>;
  if (
    candidate.mode !== "agent_query" ||
    typeof candidate.query !== "string" ||
    typeof candidate.matchClassRank !== "number" ||
    typeof candidate.recencyMs !== "number" ||
    typeof candidate.id !== "string"
  ) {
    throw invalid;
  }
  if (candidate.query !== query) {
    throw new CursorError("fetch_agents cursor does not match current query");
  }
  return candidate as AgentQueryCursor;
}

function isAfterAgentQueryCursor(
  item: { candidate: AgentDirectoryCandidate; matchClass: MatchClass; recencyMs: number },
  cursor: AgentQueryCursor,
): boolean {
  const itemRank = AGENT_MATCH_CLASS_CURSOR_ORDER[item.matchClass];
  if (itemRank !== cursor.matchClassRank) {
    return itemRank > cursor.matchClassRank;
  }
  if (item.recencyMs !== cursor.recencyMs) {
    return item.recencyMs < cursor.recencyMs;
  }
  return item.candidate.id.localeCompare(cursor.id) > 0;
}

interface AgentAttentionCursor {
  mode: "agent_attention";
  requiresAttention: boolean;
  statusRank: number;
  recencyMs: number;
  id: string;
}

function encodeAgentAttentionCursor(agent: ListedFacts): string {
  const payload: AgentAttentionCursor = {
    mode: "agent_attention",
    requiresAttention: agent.requiresAttention ?? false,
    statusRank: AGENT_STATUS_SORT_ORDER[agent.status] ?? 999,
    recencyMs: resolveAgentListActivityTime(agent),
    id: agent.id,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeAgentAttentionCursor(token: string): AgentAttentionCursor {
  const invalid = new CursorError("Invalid fetch_agents cursor");
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {
    throw invalid;
  }
  if (!parsed || typeof parsed !== "object") {
    throw invalid;
  }
  const candidate = parsed as Partial<AgentAttentionCursor>;
  if (
    candidate.mode !== "agent_attention" ||
    typeof candidate.requiresAttention !== "boolean" ||
    typeof candidate.statusRank !== "number" ||
    typeof candidate.recencyMs !== "number" ||
    typeof candidate.id !== "string"
  ) {
    throw invalid;
  }
  return candidate as AgentAttentionCursor;
}

function isAfterAgentAttentionCursor(agent: ListedFacts, cursor: AgentAttentionCursor): boolean {
  const attentionDelta =
    Number(cursor.requiresAttention) - Number(agent.requiresAttention ?? false);
  if (attentionDelta !== 0) {
    return attentionDelta > 0;
  }
  const statusRank = AGENT_STATUS_SORT_ORDER[agent.status] ?? 999;
  if (statusRank !== cursor.statusRank) {
    return statusRank > cursor.statusRank;
  }
  const recencyMs = resolveAgentListActivityTime(agent);
  if (recencyMs !== cursor.recencyMs) {
    return recencyMs < cursor.recencyMs;
  }
  return agent.id.localeCompare(cursor.id) > 0;
}

/** The filters a scan also gives the database. */
function matchesListingState(
  agent: Pick<ListedFacts, "status" | "archivedAt" | "labels">,
  filter: Pick<QueryAgentsInput, "statuses" | "archivedOnly" | "excludeSubagents">,
): boolean {
  if (filter.statuses?.length && !filter.statuses.includes(agent.status)) return false;
  if (filter.archivedOnly && !agent.archivedAt) return false;
  return !(filter.excludeSubagents && isDelegatedAgent(agent));
}

export function matchesAgentSnapshotFilters(
  agent: ListedFacts,
  filter: {
    cwd?: string;
    statuses?: readonly AgentSnapshotPayload["status"][];
    requiresAttention?: boolean;
    thinkingOptionId?: string | null;
    archivedOnly?: boolean;
    excludeSubagents?: boolean;
  },
  cwdMatcher: (filterCwd: string | undefined, candidateCwd: string) => boolean = matchesAgentCwd,
): boolean {
  if (!matchesListingState(agent, filter)) {
    return false;
  }
  if (!cwdMatcher(filter.cwd, agent.cwd)) {
    return false;
  }
  if (
    typeof filter.requiresAttention === "boolean" &&
    (agent.requiresAttention ?? false) !== filter.requiresAttention
  ) {
    return false;
  }
  if (!thinkingOptionMatches(agent, filter.thinkingOptionId)) {
    return false;
  }
  return true;
}

export function matchesAgentCwd(filterCwd: string | undefined, candidateCwd: string): boolean {
  const trimmed = filterCwd?.trim();
  if (!trimmed) return true;
  return isSameOrDescendantPath(expandUserPath(trimmed), expandUserPath(candidateCwd));
}

export function agentQueryMatchClass(
  query: string,
  agent: ListedFacts,
  project: ProjectPlacementPayload | null,
  workspace?: PersistedWorkspaceRecord | null,
): MatchClass | null {
  const trimmed = query.trim();
  if (!trimmed) return "word";
  const model = agent.runtimeInfo?.model ?? agent.model ?? "";
  const fields = [
    agent.title ?? "",
    agent.id,
    agent.cwd,
    project?.workspaceName ?? workspace?.title ?? workspace?.displayName ?? "",
    project?.checkout.currentBranch ?? workspace?.branch ?? "",
    project?.projectName ?? "",
    agent.provider,
    model,
    model ? `${agent.provider}/${model}` : "",
  ];
  return textFieldsMatchClass(trimmed, fields);
}

function thinkingOptionMatches(
  agent: ListedFacts,
  thinkingOptionId: string | null | undefined,
): boolean {
  if (thinkingOptionId === undefined) return true;
  const expected = resolveEffectiveThinkingOptionId({
    configuredThinkingOptionId: thinkingOptionId ?? null,
  });
  const resolved =
    agent.effectiveThinkingOptionId ??
    resolveEffectiveThinkingOptionId({
      runtimeInfo: agent.runtimeInfo,
      configuredThinkingOptionId: agent.thinkingOptionId ?? null,
    });
  return resolved === expected;
}

/** Public agent discovery owns background visibility for live and durable records. */
export class AgentDirectory {
  private readonly pager = createFetchAgentsPager();
  private readonly orderedPager = createOrderedAgentPager();

  constructor(
    private readonly deps: {
      manager: Pick<AgentManager, "listAgents">;
      storage: Pick<
        AgentStorage,
        "get" | "getMany" | "peek" | "listRows" | "listOrdered" | "lastUserMessageAtByWorkspace"
      >;
      workspaces: Pick<WorkspaceRegistry, "get">;
      listWorkspaceProjectKeys?(
        workspaceIds: readonly string[],
      ): Promise<ReadonlyMap<string, string | null>>;
      resolveProjectPlacement?(workspaceId: string): Promise<ProjectPlacementPayload | null>;
      projectLive(agent: ManagedAgent): Promise<AgentSnapshotPayload>;
      projectStored(
        record: StoredAgentRecord,
        providers: ReadonlySet<string>,
      ): AgentSnapshotPayload;
      isProviderVisible(provider: string): boolean;
      registeredProviders(): readonly string[];
      /**
       * Fork (docs/hidden-chats.md): set for agent-facing callers. Hidden chats are left out,
       * and a hidden parent's link is cut before label filters run.
       */
      view?: AgentView;
    },
  ) {}

  private get view(): AgentView {
    return this.deps.view ?? OWNER_VIEW;
  }

  private projectStored(
    record: StoredAgentRecord,
    providers: ReadonlySet<string>,
  ): AgentSnapshotPayload {
    return withVisibleLinks(this.deps.projectStored(record, providers), this.view);
  }

  /** Human prompt recency includes archived/unavailable agents without projecting their UI payloads. */
  async workspaceLastUserMessageTimes(
    workspaceIds?: Iterable<string>,
  ): Promise<Map<string, string>> {
    const requested = workspaceIds ? new Set(workspaceIds) : undefined;
    const live = this.deps.manager.listAgents();
    const times = new Map(
      await this.deps.storage.lastUserMessageAtByWorkspace(requested, {
        excludeAgentIds: live.map((agent) => agent.id),
      }),
    );
    for (const agent of live) {
      if (agent.internal || agent.background || !agent.workspaceId || !agent.lastUserMessageAt)
        continue;
      if (requested && !requested.has(agent.workspaceId)) continue;
      const at = agent.lastUserMessageAt.toISOString();
      if (at > (times.get(agent.workspaceId) ?? "")) times.set(agent.workspaceId, at);
    }
    return times;
  }

  async includes(
    agent: DiscoverableAgent,
    visibility: BackgroundVisibility = false,
  ): Promise<boolean> {
    const workspace = agent.workspaceId ? await this.deps.workspaces.get(agent.workspaceId) : null;
    return admits(agent, workspace?.background === true, visibility);
  }

  private async appendAncestors(
    live: ManagedAgent[],
    selectedLive: ManagedAgent[],
    rows: AgentRow[],
  ): Promise<void> {
    const selectedIds = new Set([...selectedLive, ...rows].map((agent) => agent.id));
    const liveById = new Map(live.map((agent) => [agent.id, agent]));
    const pending: Pick<AgentRow, "labels">[] = [...selectedLive, ...rows];
    for (const agent of pending) {
      const parentId = getParentAgentIdFromLabels(agent.labels);
      if (!parentId || selectedIds.has(parentId)) continue;
      selectedIds.add(parentId);
      const liveParent = liveById.get(parentId);
      if (liveParent) {
        pending.push(liveParent);
        selectedLive.push(liveParent);
      } else {
        const storedParent = await this.deps.storage.get(parentId);
        if (storedParent) {
          pending.push(storedParent);
          rows.push(toAgentRow(storedParent));
        }
      }
    }
  }

  async list(filter?: AgentDirectoryFilter): Promise<AgentSnapshotPayload[]> {
    return (await this.listCandidates(filter)).flatMap((row) => row.snapshot() ?? []);
  }

  async listCandidates(filter?: AgentDirectoryFilter): Promise<AgentDirectoryCandidate[]> {
    const requested = filter?.workspaceIds ? new Set(filter.workspaceIds) : null;
    const live = this.deps.manager.listAgents();
    const liveIds = new Set(live.map((agent) => agent.id));
    const visibility = filter?.includeBackground ?? false;
    const rows = await this.deps.storage.listRows({
      workspaceIds: requested ?? undefined,
      includeArchived: filter?.includeArchived,
    });
    const selectedLive = requested
      ? live.filter((agent) => requested.has(agent.workspaceId ?? ""))
      : live;
    if (filter?.includeAncestors && requested) {
      await this.appendAncestors(live, selectedLive, rows);
    }

    const backgroundWorkspaceIds = await this.backgroundWorkspaceIds(
      [...selectedLive, ...rows],
      visibility,
    );
    const matches = (agent: FilterableAgent) =>
      matchesDirectoryFilter(agent, filter, backgroundWorkspaceIds, this.view);
    const providers = new Set(this.deps.registeredProviders());
    const project = (agentId: string) => {
      const record = this.deps.storage.peek(agentId);
      return record && this.projectStored(record, providers);
    };
    const listing = { liveIds, providers, includeUnavailable: filter?.includeUnavailablePersisted };
    const stored = rows
      .filter((row) => matches(row) && this.listsStored(row, listing))
      .map((row) => new DirectoryCandidate(withVisibleLinks(row, this.view), project, row.labels));
    return [...(await this.liveCandidates(selectedLive, matches)), ...stored];
  }

  private async liveCandidates(
    live: ManagedAgent[],
    matches: (agent: FilterableAgent) => boolean,
  ): Promise<AgentDirectoryCandidate[]> {
    const active = await Promise.all(
      live
        .filter(matches)
        .map(async (agent) => withVisibleLinks(await this.deps.projectLive(agent), this.view)),
    );
    return active
      .filter((agent) => matches(agent) && this.deps.isProviderVisible(agent.provider))
      .map((agent) => new DirectoryCandidate(agent, () => agent));
  }

  /** A stored agent is listed unless it is live, hidden, or left without its provider. */
  private listsStored(
    agent: Pick<StoredAgentRecord, "id" | "provider">,
    listing: {
      liveIds: ReadonlySet<string>;
      providers: ReadonlySet<string>;
      includeUnavailable: boolean | undefined;
    },
  ): boolean {
    return (
      !listing.liveIds.has(agent.id) &&
      !this.view.hides(agent.id) &&
      this.deps.isProviderVisible(agent.provider) &&
      (listing.includeUnavailable || isStoredAgentProviderAvailable(agent, listing.providers))
    );
  }

  private async backgroundWorkspaceIds(
    agents: readonly { workspaceId?: string }[],
    visibility: BackgroundVisibility,
  ): Promise<Set<string>> {
    const background = new Set<string>();
    if (visibility === true) return background;
    const workspaceIds = new Set<string>();
    for (const agent of agents) {
      if (agent.workspaceId) workspaceIds.add(agent.workspaceId);
    }
    for (const id of workspaceIds) {
      if ((await this.deps.workspaces.get(id))?.background) background.add(id);
    }
    return background;
  }

  /**
   * Agents after `cursor` in `sort` order, a batch at a time, so a listing reads only as far as it
   * gets. The database has no title or status order, so those list every agent in one batch.
   * A listing files agents under their workspace, so one without a workspace is never yielded.
   */
  async *scan(input: ScanAgentsInput): AsyncGenerator<ListedAgent[]> {
    const { sort, cursor } = input;
    const filter = input.filter.archivedOnly
      ? { ...input.filter, includeArchived: true }
      : input.filter;
    // The database would match a hidden parent's link, which this caller must not see.
    if (filter.labels && visibleLabels(filter.labels, this.view) !== filter.labels) return;
    const listed = (agent: DirectoryCandidate) =>
      agent.workspaceId !== undefined && matchesListingState(agent.listingState, filter);
    const order = databaseOrder(sort);
    if (!order) {
      const candidates = await this.listCandidates({
        ...filter,
        workspaceIds: filter.workspaceId ? [filter.workspaceId] : undefined,
      });
      const sorted = this.pager.sorted(candidates.filter(listed), sort);
      yield cursor
        ? sorted.filter((agent) => this.pager.compareWithCursor(agent, cursor, sort) > 0)
        : sorted;
      return;
    }

    const orderedSort = [order];
    const direction = order.direction === "asc" ? 1 : -1;
    const orderedCursor = cursor && { ...cursor, sort: orderedSort };
    const live = this.deps.manager.listAgents();
    const liveIds = new Set(live.map((agent) => agent.id));
    const selectedLive = filter.workspaceId
      ? live.filter((agent) => agent.workspaceId === filter.workspaceId)
      : live;
    const providers = new Set(this.deps.registeredProviders());
    const liveBackground = await this.backgroundWorkspaceIds(
      selectedLive,
      filter.includeBackground ?? false,
    );
    const liveListed = await this.liveCandidates(selectedLive, (agent) =>
      matchesDirectoryFilter(agent, filter, liveBackground, this.view),
    );
    let pendingLive = liveListed.filter(listed);
    const listing = { liveIds, providers, includeUnavailable: filter.includeUnavailablePersisted };

    let from: AgentOrderPosition | undefined = cursor
      ? { sortValue: Number(cursor.values[order.key]), inclusive: true }
      : undefined;
    let limit = input.firstBatchSize;
    for (;;) {
      const batch = await this.deps.storage.listOrdered({
        key: order.key,
        direction: order.direction,
        workspaceId: filter.workspaceId,
        archived: archivedState(filter),
        labels: filter.labels,
        statuses: filter.statuses,
        excludeSubagents: filter.excludeSubagents,
        from,
        limit,
      });
      const background = await this.backgroundWorkspaceIds(
        batch.rows,
        filter.includeBackground ?? false,
      );
      const stored = batch.rows
        .filter(
          (row) =>
            admitsIn(row, background, filter.includeBackground ?? false) &&
            this.listsStored(row, listing),
        )
        .map((row) => new StoredRowAgent(row));

      // Live agents that sort no later than where this batch ends belong to it.
      const end = batch.next?.sortValue;
      const isDue = (agent: AgentDirectoryCandidate) =>
        end === undefined || (agent.orderValue(order.key) - end) * direction <= 0;
      const merged = this.orderedPager.sorted<OrderedAgent>(
        [...pendingLive.filter(isDue), ...stored],
        orderedSort,
      );
      pendingLive = pendingLive.filter((agent) => !isDue(agent));
      yield orderedCursor
        ? merged.filter(
            (agent) => this.orderedPager.compareWithCursor(agent, orderedCursor, orderedSort) > 0,
          )
        : merged;

      if (!batch.next) return;
      from = batch.next;
      limit = SCAN_BATCH_SIZE;
      await yieldToEventLoop();
    }
  }

  /** The payloads of listed agents, their records read together. Null for one that is gone by now. */
  async load(agents: readonly ListedAgent[]): Promise<(AgentSnapshotPayload | null)[]> {
    const unread = agents.filter((agent) => agent.payload === undefined).map((agent) => agent.id);
    if (unread.length === 0) return agents.map((agent) => agent.payload ?? null);
    const records = await this.deps.storage.getMany(unread);
    const providers = new Set(this.deps.registeredProviders());
    return agents.map((agent) => {
      if (agent.payload !== undefined) return agent.payload;
      const record = records.get(agent.id);
      return record ? this.projectStored(record, providers) : null;
    });
  }

  async queryAgents(input: QueryAgentsInput = {}): Promise<QueryAgentsResult> {
    const queryText = input.query?.trim() ?? "";
    if (queryText.length === 0) {
      return this.queryAgentsByDefaultSort(input);
    }

    const decodedQueryCursor = input.cursor
      ? decodeAgentQueryCursor(input.cursor, queryText)
      : null;
    const candidates = await this.loadQueryCandidates(input);
    const getPlacement = this.createCachedPlacementLoader(
      input.activePlacementsByWorkspaceId ?? null,
    );
    const matched = await this.matchAndRankAgents(candidates, input, queryText, getPlacement);

    const totalCount = matched.length;
    const afterCursor = decodedQueryCursor
      ? matched.filter((item) => isAfterAgentQueryCursor(item, decodedQueryCursor))
      : matched;

    const sliced = input.limit !== undefined ? afterCursor.slice(0, input.limit) : afterCursor;
    const entries = await this.readEntries(
      sliced.map((item) => item.candidate),
      getPlacement,
    );
    const hasMore = sliced.length < afterCursor.length;
    const lastSelected = sliced.at(-1);
    const nextCursor =
      hasMore && lastSelected
        ? encodeAgentQueryCursor({
            query: queryText,
            matchClass: lastSelected.matchClass,
            recencyMs: lastSelected.recencyMs,
            id: lastSelected.candidate.id,
          })
        : null;
    return { entries, totalCount, hasMore, nextCursor };
  }

  /** Reads only the records of the page. One that is gone by now is left out. */
  private async readEntries(
    page: readonly AgentDirectoryCandidate[],
    getPlacement: (workspaceId: string | undefined) => Promise<ProjectPlacementPayload | null>,
  ): Promise<QueryAgentsEntry[]> {
    const entries: QueryAgentsEntry[] = [];
    for (let start = 0; start < page.length; start += PAGE_BATCH_SIZE) {
      if (start > 0) await yieldToEventLoop();
      for (const agent of await this.load(page.slice(start, start + PAGE_BATCH_SIZE))) {
        if (agent) entries.push({ agent, project: await getPlacement(agent.workspaceId) });
      }
    }
    return entries;
  }

  private async queryAgentsByDefaultSort(input: QueryAgentsInput): Promise<QueryAgentsResult> {
    const attentionOrder = input.order === "attention";
    const sort: SortSpec<FetchAgentsSortKey>[] = this.pager.normalizeSort(undefined);
    const decodedAttentionCursor =
      attentionOrder && input.cursor ? decodeAgentAttentionCursor(input.cursor) : null;
    const decodedDefaultCursor =
      !attentionOrder && input.cursor ? this.pager.decode(input.cursor, sort) : null;
    const candidates = await this.loadQueryCandidates(input);
    const projectKeys =
      input.projectKeys && input.projectKeys.length > 0
        ? new Set(input.projectKeys.filter((item) => item.trim().length > 0))
        : null;
    const activePlacements = input.activePlacementsByWorkspaceId ?? null;
    const getPlacement = this.createCachedPlacementLoader(activePlacements);

    const eligible = await this.filterDefaultSortMembership({
      candidates,
      activePlacements,
      projectKeys,
      requireProjectPlacement: input.requireProjectPlacement === true,
      includeProjectless: input.includeProjectless !== false,
      getPlacement,
    });

    eligible.sort((left, right) =>
      attentionOrder
        ? compareAgentListItems(left.facts, right.facts)
        : this.pager.compare(left, right, sort),
    );
    const totalCount = eligible.length;
    let afterCursor = eligible;
    if (decodedAttentionCursor) {
      afterCursor = eligible.filter((agent) =>
        isAfterAgentAttentionCursor(agent.facts, decodedAttentionCursor),
      );
    } else if (decodedDefaultCursor) {
      afterCursor = eligible.filter(
        (agent) => this.pager.compareWithCursor(agent, decodedDefaultCursor, sort) > 0,
      );
    }

    const sliced = input.limit !== undefined ? afterCursor.slice(0, input.limit) : afterCursor;
    const entries = await this.readEntries(sliced, getPlacement);
    const hasMore = sliced.length < afterCursor.length;
    const lastSelected = sliced.at(-1);
    let nextCursor: string | null = null;
    if (hasMore && lastSelected) {
      nextCursor = attentionOrder
        ? encodeAgentAttentionCursor(lastSelected.facts)
        : this.pager.encode(lastSelected, sort);
    }
    return { entries, totalCount, hasMore, nextCursor };
  }

  private async filterDefaultSortMembership(input: {
    candidates: AgentDirectoryCandidate[];
    activePlacements: ReadonlyMap<string, ProjectPlacementPayload | null> | null;
    projectKeys: ReadonlySet<string> | null;
    requireProjectPlacement: boolean;
    includeProjectless: boolean;
    getPlacement: (workspaceId: string | undefined) => Promise<ProjectPlacementPayload | null>;
  }): Promise<AgentDirectoryCandidate[]> {
    const {
      candidates,
      activePlacements,
      projectKeys,
      requireProjectPlacement,
      includeProjectless,
      getPlacement,
    } = input;
    if (activePlacements) {
      if (!projectKeys?.size && includeProjectless) return candidates;
      return candidates.filter((agent) => {
        if (!agent.workspaceId) return false;
        const placement = activePlacements.get(agent.workspaceId);
        if (!includeProjectless && !placement) return false;
        return !projectKeys?.size || Boolean(placement && projectKeys.has(placement.projectKey));
      });
    }
    if (!requireProjectPlacement && includeProjectless && !projectKeys?.size) {
      return candidates;
    }
    if (this.deps.listWorkspaceProjectKeys) {
      const uniqueWorkspaceIds = [
        ...new Set(
          candidates
            .map((agent) => agent.workspaceId)
            .filter((workspaceId): workspaceId is string => Boolean(workspaceId)),
        ),
      ];
      const projectKeysByWorkspaceId = await this.deps.listWorkspaceProjectKeys(uniqueWorkspaceIds);
      return candidates.filter((agent) => {
        if (!agent.workspaceId || !projectKeysByWorkspaceId.has(agent.workspaceId)) return false;
        const projectKey = projectKeysByWorkspaceId.get(agent.workspaceId) ?? null;
        if (!projectKeys?.size) return includeProjectless || projectKey !== null;
        return projectKey !== null && projectKeys.has(projectKey);
      });
    }
    const placements = await Promise.all(
      candidates.map((agent) => getPlacement(agent.workspaceId)),
    );
    return candidates.filter((_, index) => {
      const placement = placements[index];
      if (!placement) return false;
      return !projectKeys?.size || projectKeys.has(placement.projectKey);
    });
  }

  private async loadQueryCandidates(input: QueryAgentsInput): Promise<AgentDirectoryCandidate[]> {
    const workspaceIdFilter = input.workspaceId?.trim() || undefined;
    let candidates = await this.listCandidates({
      workspaceIds: workspaceIdFilter ? [workspaceIdFilter] : undefined,
      labels: input.labels,
      includeArchived: input.includeArchived,
      includeBackground: input.includeBackground,
      includeUnavailablePersisted: input.includeUnavailablePersisted,
    });
    if (workspaceIdFilter) {
      candidates = candidates.filter((agent) => agent.workspaceId === workspaceIdFilter);
    }
    const activePlacements = input.activePlacementsByWorkspaceId ?? null;
    if (activePlacements) {
      candidates = candidates.filter(
        (agent) =>
          !agent.archivedAt && agent.workspaceId != null && activePlacements.has(agent.workspaceId),
      );
    }
    return candidates.filter((agent) => matchesAgentSnapshotFilters(agent.facts, input));
  }

  private async matchAndRankAgents(
    candidates: AgentDirectoryCandidate[],
    input: QueryAgentsInput,
    queryText: string,
    getPlacement: (workspaceId: string | undefined) => Promise<ProjectPlacementPayload | null>,
  ): Promise<
    Array<{ candidate: AgentDirectoryCandidate; matchClass: MatchClass; recencyMs: number }>
  > {
    const projectKeys =
      input.projectKeys && input.projectKeys.length > 0
        ? new Set(input.projectKeys.filter((item) => item.trim().length > 0))
        : null;
    const getWorkspaceRecord = this.createCachedWorkspaceLoader();

    const includeProjectless = input.includeProjectless !== false;
    const hydrated = await Promise.all(
      candidates.map(async (candidate) => {
        const agent = candidate.facts;
        const project = await getPlacement(agent.workspaceId);
        if (projectKeys?.size && (!project || !projectKeys.has(project.projectKey))) return null;
        const workspace =
          !project && agent.workspaceId ? await getWorkspaceRecord(agent.workspaceId) : null;
        if (
          (input.requireProjectPlacement || !includeProjectless) &&
          !project &&
          (!includeProjectless || !workspace || workspace.projectId !== null)
        ) {
          return null;
        }
        const matchClass = agentQueryMatchClass(queryText, agent, project, workspace);
        return (
          matchClass && { candidate, matchClass, recencyMs: resolveAgentListActivityTime(agent) }
        );
      }),
    );

    const matched = hydrated.filter((item): item is NonNullable<typeof item> => item !== null);
    matched.sort((left, right) => {
      const classDelta = compareMatchClasses(left.matchClass, right.matchClass);
      if (classDelta !== 0) return classDelta;
      if (right.recencyMs !== left.recencyMs) return right.recencyMs - left.recencyMs;
      return left.candidate.id.localeCompare(right.candidate.id);
    });
    return matched;
  }

  private createCachedPlacementLoader(
    activePlacements: ReadonlyMap<string, ProjectPlacementPayload | null> | null,
  ): (workspaceId: string | undefined) => Promise<ProjectPlacementPayload | null> {
    const cache = new Map<string, Promise<ProjectPlacementPayload | null>>();
    return (workspaceId) => {
      if (!workspaceId) return Promise.resolve(null);
      if (activePlacements) {
        return Promise.resolve(activePlacements.get(workspaceId) ?? null);
      }
      const cached = cache.get(workspaceId);
      if (cached) return cached;
      const promise = this.deps.resolveProjectPlacement
        ? this.deps.resolveProjectPlacement(workspaceId)
        : Promise.resolve(null);
      cache.set(workspaceId, promise);
      return promise;
    };
  }

  private createCachedWorkspaceLoader(): (
    workspaceId: string | undefined,
  ) => Promise<PersistedWorkspaceRecord | null> {
    const cache = new Map<string, Promise<PersistedWorkspaceRecord | null>>();
    return (workspaceId) => {
      if (!workspaceId) return Promise.resolve(null);
      const cached = cache.get(workspaceId);
      if (cached) return cached;
      const promise = this.deps.workspaces.get(workspaceId);
      cache.set(workspaceId, promise);
      return promise;
    };
  }
}

type FilterableAgent = DiscoverableAgent & {
  id: string;
  archivedAt?: string | null;
  labels?: Record<string, string>;
};

function matchesDirectoryFilter(
  agent: FilterableAgent,
  filter: AgentDirectoryFilter | undefined,
  backgroundWorkspaceIds: ReadonlySet<string>,
  view: AgentView,
): boolean {
  if (view.hides(agent.id)) return false;
  if (!filter?.includeArchived && agent.archivedAt) return false;
  if (!admitsIn(agent, backgroundWorkspaceIds, filter?.includeBackground ?? false)) return false;
  if (!filter?.labels) return true;
  const labels = agent.labels ? visibleLabels(agent.labels, view) : undefined;
  return Object.entries(filter.labels).every(([key, value]) => labels?.[key] === value);
}

function admitsIn(
  agent: DiscoverableAgent,
  backgroundWorkspaceIds: ReadonlySet<string>,
  visibility: BackgroundVisibility,
): boolean {
  return admits(
    agent,
    agent.workspaceId !== undefined && backgroundWorkspaceIds.has(agent.workspaceId),
    visibility,
  );
}

function archivedState(filter: ScanAgentsFilter): "exclude" | "include" | "only" {
  if (filter.archivedOnly) return "only";
  return filter.includeArchived ? "include" : "exclude";
}

function admits(
  agent: DiscoverableAgent,
  inBackgroundWorkspace: boolean,
  visibility: BackgroundVisibility,
): boolean {
  if (agent.internal) return false;
  if (agent.background) return visibility === true;
  return !inBackgroundWorkspace || visibility !== false;
}
