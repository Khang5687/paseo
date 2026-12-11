import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Logger } from "pino";
import type {
  AgentMessagesSearchRequestMessageSchema,
  AgentMessagesSearchResponseMessageSchema,
} from "@getpaseo/protocol/messages";
import type { z } from "zod";
import { openDaemonDatabase, type DaemonDatabase } from "../../database/index.js";
import type { AgentManager } from "../agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "../agent-storage.js";
import { loadAgentHistory } from "../agent-loading.js";
import {
  resolveProjectDisplayName,
  resolveWorkspaceDisplayName,
  type PersistedProjectRecord,
  type PersistedWorkspaceRecord,
} from "../../workspace-registry.js";
import { HistoryBackfill } from "./internal/backfill.js";
import { queryTerms } from "./internal/fold.js";
import { MessageIndexer } from "./internal/indexer.js";
import { buildSnippet, compileQuery, typoAlternatives, type Snippet } from "./internal/query.js";
import {
  MessageSearchStore,
  messageSearchSchema,
  type CompiledQuery,
  type DocFilter,
  type MatchedDoc,
} from "./internal/store.js";

export { INDEX_SIZE_LIMIT_BYTES } from "./internal/backfill.js";

type SearchRequest = Omit<z.infer<typeof AgentMessagesSearchRequestMessageSchema>, "type">;
type SearchPayload = z.infer<typeof AgentMessagesSearchResponseMessageSchema>["payload"];
type SearchResult = SearchPayload["results"][number];
type SearchFilter = NonNullable<SearchRequest["filter"]>;

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
/** Indexing done before a search answers, so a message sent a moment ago is found. */
const SEARCH_SYNC_BUDGET_MS = 100;
/** One slice of background indexing; the event loop runs between slices. */
const SLICE_BUDGET_MS = 20;
const SLICE_GAP_MS = 5;
const IDLE_POLL_MS = 3_000;
/** Pause between old chats read in, so reading never crowds out the daemon. */
const BACKFILL_GAP_MS = 2_000;

export interface MessageSearchDeps {
  paseoHome: string;
  /** The daemon database the timeline lives in. */
  timelineDatabase: DaemonDatabase;
  agentManager: Pick<
    AgentManager,
    | "listAgents"
    | "getAgent"
    | "closeAgent"
    | "createAgentFromRecord"
    | "getRegisteredProviderIds"
    | "resumeAgentFromPersistence"
    | "hasStoredHistory"
  > &
    Partial<Pick<AgentManager, "waitForAgentClose" | "reconcilePendingProviderSwitch">>;
  agentStorage: AgentStorage;
  listWorkspaces(): Promise<PersistedWorkspaceRecord[]>;
  listProjects(): Promise<PersistedProjectRecord[]>;
  /** The host setting that lets old chats be read in. */
  backfillEnabled(): boolean;
  logger: Logger;
}

/** The parts of a result that depend on how the session speaks: its epoch. */
export interface MessageSearchHead {
  epoch: string;
  retirementCount: number;
}

export type MessageSearchResult = Omit<SearchResult, "hit"> & {
  hit: Omit<SearchResult["hit"], "epoch"> & { head: MessageSearchHead };
};

export type MessageSearchPage = Omit<SearchPayload, "requestId" | "error" | "results"> & {
  results: MessageSearchResult[];
};

/**
 * Word search over every chat on this host. The index is a separate file under
 * `$PASEO_HOME/search`, built from the timeline in the background and rebuilt when it cannot be
 * read; see docs/chat-search.md.
 */
export class MessageSearch {
  private readonly indexer: MessageIndexer;
  private readonly backfill: HistoryBackfill;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private backfillPlanned = false;
  private lastBackfillAt = 0;
  private working = false;

  private constructor(
    private readonly deps: MessageSearchDeps,
    private readonly database: DaemonDatabase,
    private readonly store: MessageSearchStore,
  ) {
    this.indexer = new MessageIndexer(deps.timelineDatabase, store);
    this.backfill = new HistoryBackfill({
      listRecords: () => deps.agentStorage.listAll(),
      attempted: () => store.backfilled(),
      record: (agentId, outcome) => store.recordBackfill(agentId, outcome),
      importHistory: (agentId) => this.importHistory(agentId),
      isBusy: () =>
        deps.agentManager
          .listAgents({ includeInternal: true })
          .some((agent) => agent.lifecycle === "running" || agent.lifecycle === "initializing"),
      enabled: () => deps.backfillEnabled(),
      indexBytes: () => store.sizeBytes(),
      logger: deps.logger,
    });
  }

  /** Opens the index, starting a new one when the old file cannot be used. Null when neither works. */
  static async open(deps: MessageSearchDeps): Promise<MessageSearch | null> {
    const logger = deps.logger.child({ module: "message-search" });
    const indexPath = join(deps.paseoHome, "search", "messages.db");
    await mkdir(dirname(indexPath), { recursive: true });
    for (const attempt of [1, 2]) {
      try {
        const database = openDaemonDatabase({
          path: indexPath,
          modules: [messageSearchSchema],
          logger,
        });
        return new MessageSearch({ ...deps, logger }, database, new MessageSearchStore(database));
      } catch (error) {
        logger.warn({ err: error, attempt }, "Cannot open the search index; starting a new one");
        await Promise.all(
          ["", "-wal", "-shm"].map((suffix) => rm(`${indexPath}${suffix}`, { force: true })),
        );
      }
    }
    return null;
  }

  start(): void {
    this.schedule(0);
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.database.close();
  }

  async search(request: SearchRequest): Promise<MessageSearchPage> {
    this.indexer.sync(SEARCH_SYNC_BUDGET_MS);
    const indexing = this.indexingProgress();
    const terms = queryTerms(request.query);
    const exact = compileQuery(terms);
    if (!exact) return { results: [], nextCursor: null, indexing };

    const filter = request.filter ?? {};
    const docFilter = toDocFilter(filter);
    const context = await this.loadContext();
    const find = (query: CompiledQuery) =>
      this.store
        .matchAgents(query, docFilter)
        .filter((match) => matchesFilter(match.agentId, filter, context, this.deps));

    let query = exact;
    let needles: string[] = terms;
    let matches = find(query);
    if (matches.length === 0) {
      const alternatives = typoAlternatives(terms, (predicate) => this.store.words(predicate));
      if (alternatives.size > 0) {
        query = compileQuery(terms, alternatives)!;
        needles = [...terms, ...[...alternatives.values()].flat()];
        matches = find(query);
      }
    }

    const limit = Math.min(request.limit ?? DEFAULT_LIMIT, MAX_LIMIT);
    const offset = request.cursor ?? 0;
    const scopes = this.store.scopes();
    const results = matches.slice(offset, offset + limit).flatMap((match) => {
      const best = this.store.bestMatch(match.agentId, query, docFilter);
      const scope = scopes.get(match.agentId);
      if (!best || !scope) return [];
      return [
        this.toResult({
          record: context.records.get(match.agentId)!,
          context,
          hit: { ...best, head: { epoch: scope.epoch, retirementCount: scope.retirementCount } },
          snippet: buildSnippet(best.text, needles),
          moreCount: match.count - 1,
        }),
      ];
    });
    const next = offset + limit;
    return { results, nextCursor: next < matches.length ? next : null, indexing };
  }

  private toResult(input: {
    record: StoredAgentRecord;
    context: SearchContext;
    hit: MatchedDoc & { head: MessageSearchHead };
    snippet: Snippet;
    moreCount: number;
  }): MessageSearchResult {
    const { record, context, hit } = input;
    const workspace = record.workspaceId ? context.workspaces.get(record.workspaceId) : undefined;
    const project = workspace ? context.projects.get(workspace.projectId) : undefined;
    return {
      agentId: record.id,
      title: record.title ?? null,
      provider: record.provider,
      status: this.deps.agentManager.getAgent(record.id)?.lifecycle ?? record.lastStatus,
      archivedAt: record.archivedAt ?? null,
      workspaceId: record.workspaceId ?? null,
      workspaceName: workspace ? resolveWorkspaceDisplayName(workspace) : null,
      projectId: workspace?.projectId ?? null,
      projectName: project ? resolveProjectDisplayName(project) : null,
      labels: record.labels,
      hit: {
        head: hit.head,
        seq: hit.seqEnd,
        role: hit.role,
        at: hit.at,
        snippet: input.snippet.text,
        ranges: input.snippet.ranges,
      },
      moreCount: input.moreCount,
    };
  }

  private indexingProgress(): SearchPayload["indexing"] {
    const progress = this.indexer.getProgress();
    const pending = this.backfill.pending();
    return {
      indexed: progress.indexed,
      total: progress.total + pending,
      backfill: this.backfill.getState(),
    };
  }

  private async loadContext(): Promise<SearchContext> {
    const [records, workspaces, projects] = await Promise.all([
      this.deps.agentStorage.listAll(),
      this.deps.listWorkspaces(),
      this.deps.listProjects(),
    ]);
    return {
      records: new Map(records.map((record) => [record.id, record])),
      workspaces: new Map(workspaces.map((workspace) => [workspace.workspaceId, workspace])),
      projects: new Map(projects.map((project) => [project.projectId, project])),
    };
  }

  private async importHistory(agentId: string): Promise<void> {
    const wasLoaded = this.deps.agentManager.getAgent(agentId) !== null;
    await loadAgentHistory(agentId, {
      agentManager: this.deps.agentManager,
      agentStorage: this.deps.agentStorage,
      purpose: "history",
      logger: this.deps.logger,
    });
    const agent = this.deps.agentManager.getAgent(agentId);
    if (!wasLoaded && agent && agent.lifecycle !== "running") {
      await this.deps.agentManager.closeAgent(agentId);
    }
  }

  private schedule(delayMs: number): void {
    if (this.closed) return;
    this.timer = setTimeout(() => void this.tick(), delayMs);
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    if (this.closed || this.working) return;
    this.working = true;
    let delay = IDLE_POLL_MS;
    try {
      if (!this.indexer.sync(SLICE_BUDGET_MS)) {
        delay = SLICE_GAP_MS;
      } else {
        if (!this.backfillPlanned) {
          await this.backfill.plan(this.indexer.getProgress().agentIds);
          this.backfillPlanned = true;
        }
        if (Date.now() - this.lastBackfillAt >= BACKFILL_GAP_MS && (await this.backfill.step())) {
          this.lastBackfillAt = Date.now();
          delay = SLICE_GAP_MS;
        }
      }
    } catch (error) {
      this.deps.logger.warn({ err: error }, "Search indexing failed; trying again later");
    } finally {
      this.working = false;
      this.schedule(delay);
    }
  }
}

interface SearchContext {
  records: Map<string, StoredAgentRecord>;
  workspaces: Map<string, PersistedWorkspaceRecord>;
  projects: Map<string, PersistedProjectRecord>;
}

function toDocFilter(filter: SearchFilter): DocFilter {
  return {
    ...(filter.author ? { role: filter.author } : {}),
    ...(filter.since ? { since: filter.since } : {}),
    ...(filter.until ? { until: filter.until } : {}),
  };
}

function matchesArchived(record: StoredAgentRecord, archived: SearchFilter["archived"]): boolean {
  if (archived === "hide") return !record.archivedAt;
  if (archived === "only") return Boolean(record.archivedAt);
  return true;
}

/** The chat passes every filter on its own fields; internal chats never show. */
function matchesFilter(
  agentId: string,
  filter: SearchFilter,
  context: SearchContext,
  deps: Pick<MessageSearchDeps, "agentManager">,
): boolean {
  const record = context.records.get(agentId);
  if (!record || record.internal || !matchesArchived(record, filter.archived)) return false;
  if (filter.providers?.length && !filter.providers.includes(record.provider)) return false;
  if (filter.projectIds?.length) {
    const workspace = record.workspaceId ? context.workspaces.get(record.workspaceId) : undefined;
    if (!workspace || !filter.projectIds.includes(workspace.projectId)) return false;
  }
  if (filter.statuses?.length) {
    const status = deps.agentManager.getAgent(agentId)?.lifecycle ?? record.lastStatus;
    if (!filter.statuses.includes(status)) return false;
  }
  return Object.entries(filter.labels ?? {}).every(([key, value]) => record.labels[key] === value);
}
