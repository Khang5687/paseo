import { createHash } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import type { Logger } from "pino";
import type { AgentMessagesCopyPut } from "@getpaseo/client/internal/daemon-client";
import type {
  AgentMessagesSearchRequestMessageSchema,
  AgentMessagesSearchResponseMessageSchema,
} from "@getpaseo/protocol/messages";
import { findPattern } from "@getpaseo/protocol/search/find-text";
import type { z } from "zod";
import { SearchPageBuilder, type SearchPage } from "../timeline/index.js";
import { openDaemonDatabase, type DaemonDatabase } from "../../database/index.js";
import type { AgentManager } from "../agent-manager.js";
import type { AgentRow, AgentStorage } from "../agent-storage.js";
import { readHistoryInBackground } from "../agent-loading.js";
import {
  resolveProjectDisplayName,
  resolveWorkspaceDisplayName,
  type PersistedProjectRecord,
  type PersistedWorkspaceRecord,
} from "../../workspace-registry.js";
import { HistoryBackfill } from "./internal/backfill.js";
import {
  readCopyState,
  sendCopy,
  takeCopy,
  withHash,
  type CopiedChatFields,
  type MessageCopyState,
  type MessageCopyTarget,
} from "./internal/copies.js";
import { ChatText, type HeldChat, type HeldMessage } from "./internal/chat-text.js";
import { queryTerms } from "./internal/fold.js";
import { MessageIndexer } from "./internal/indexer.js";
import { compileQuery } from "./internal/query.js";
import { SearchThread } from "./internal/search-thread.js";
import {
  LOCAL_HOST,
  MessageSearchStore,
  messageSearchSchema,
  type BestHit,
  type CompiledQuery,
  type DocFilter,
  type MessageSearchQueries,
} from "./internal/store.js";

export { INDEX_SIZE_LIMIT_BYTES } from "./internal/backfill.js";
export type { MessageCopyTarget } from "./internal/copies.js";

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
/** Counting matches in one chat before the event loop runs. */
const FIND_SLICE_MS = 8;
const IDLE_POLL_MS = 3_000;
/** Pause between old chats read in, so reading never crowds out the daemon. */
const BACKFILL_GAP_MS = 2_000;
/** How often the copy on the target host is brought up to date, while anything changed. */
const COPY_POLL_MS = 15_000;
/** After a failed push (the target is unreachable, say). */
const COPY_RETRY_MS = 60_000;
/** Ask the target even when nothing changed here, in case its copy was lost. */
const COPY_RECHECK_MS = 10 * 60_000;

export interface MessageSearchDeps {
  paseoHome: string;
  /** The daemon database the timeline lives in. */
  timelineDatabase: DaemonDatabase;
  agentManager: Pick<
    AgentManager,
    | "listAgents"
    | "getAgent"
    | "closeAgent"
    | "ensureAgentInitialized"
    | "isAgentInitializing"
    | "loadAgentFromRecord"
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
  /** Where this host pushes a copy of its index, and how to reach it. Absent: it pushes none. */
  copies?: {
    /** The always-on host this host sends copies to; null for none. */
    targetServerId(): Promise<string | null>;
    useTarget<T>(serverId: string, action: (target: MessageCopyTarget) => Promise<T>): Promise<T>;
  };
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
 * Word search over every chat on this host, and over the copies other hosts pushed here. The index
 * is a separate file under `$PASEO_HOME/search`, built from the timeline in the background and
 * rebuilt when it cannot be read; see docs/chat-search.md.
 */
export class MessageSearch {
  private readonly indexer: MessageIndexer;
  private readonly chatText: ChatText;
  private readonly backfill: HistoryBackfill;
  /** The event loop turn the last waiting Find goes on in. */
  private findTurn: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private copyTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private backfillPlanned = false;
  private lastBackfillAt = 0;
  private working = false;
  /** What the last push that reached the target sent, and when. */
  private lastCopy: { signature: string; at: number; full: boolean } | null = null;

  private constructor(
    private readonly deps: MessageSearchDeps,
    private readonly database: DaemonDatabase,
    private readonly store: MessageSearchStore,
    private readonly thread: SearchThread,
  ) {
    this.indexer = new MessageIndexer(deps.timelineDatabase, store);
    this.chatText = new ChatText(store);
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
        return new MessageSearch(
          { ...deps, logger },
          database,
          new MessageSearchStore(database),
          new SearchThread(indexPath),
        );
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
    if (this.deps.copies) this.scheduleCopy(COPY_POLL_MS);
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.copyTimer);
    this.timer = undefined;
    this.copyTimer = undefined;
    this.chatText.release();
    // First, so that the database closes the file's last connection, which removes the WAL.
    await this.thread.close();
    this.database.close();
  }

  /**
   * Searches this host's chats, or with `sourceServerId` the copy another host pushed here. A
   * copied chat's fields are as its host last sent them.
   */
  async search(request: SearchRequest): Promise<MessageSearchPage> {
    const host = request.sourceServerId ?? LOCAL_HOST;
    let indexing: SearchPayload["indexing"];
    let chatOf: (agentId: string) => SearchChat | null;
    if (host === LOCAL_HOST) {
      const deadline = performance.now() + SEARCH_SYNC_BUDGET_MS;
      while (!this.indexer.sync(SLICE_BUDGET_MS) && performance.now() < deadline) {
        await this.nextTurn();
      }
      indexing = this.indexingProgress();
      const context = await this.loadContext();
      chatOf = (agentId) => {
        const record = context.chats.get(agentId);
        return record ? this.localChat(record, context) : null;
      };
    } else {
      const chats = this.store.copiedChats(host);
      indexing = { indexed: chats.size, total: chats.size, backfill: "done" };
      chatOf = (agentId) => {
        const chat = chats.get(agentId);
        if (!chat) return null;
        const { hash: _hash, ...fields } = chat;
        return fields;
      };
    }
    const terms = queryTerms(request.query);
    const exact = compileQuery(terms);
    if (!exact) return { results: [], nextCursor: null, indexing };

    const filter = request.filter ?? {};
    const docFilter = toDocFilter(filter);
    const find = async (query: CompiledQuery) => {
      const found = await this.query("matchAgents", query, docFilter, host);
      return found.flatMap((match) => {
        const chat = chatOf(match.agentId);
        return chat && matchesFilter(chat, filter) ? [{ ...match, chat }] : [];
      });
    };

    let query = exact;
    let needles: string[] = terms;
    let matches = await find(query);
    if (matches.length === 0) {
      const alternatives = await this.query("typoAlternatives", terms);
      if (alternatives.size > 0) {
        query = compileQuery(terms, alternatives)!;
        needles = [...terms, ...[...alternatives.values()].flat()];
        matches = await find(query);
      }
    }

    const limit = Math.min(request.limit ?? DEFAULT_LIMIT, MAX_LIMIT);
    const offset = request.cursor ?? 0;
    const page = matches.slice(offset, offset + limit);
    const agentIds = page.map((match) => match.agentId);
    const hits = await this.query("bestHits", {
      agentIds,
      query,
      filter: docFilter,
      host,
      needles,
    });
    const results = page.flatMap((match) => {
      const hit = hits.get(match.agentId);
      return hit ? [toResult({ chat: match.chat, hit, moreCount: match.count - 1 })] : [];
    });
    const next = offset + limit;
    return { results, nextCursor: next < matches.length ? next : null, indexing };
  }

  /**
   * Find in one chat: every message that matches, in history order, as `searchTimeline` lists them
   * but from the index, which holds the text of the chat's messages ready to search. A chat the
   * index does not hold yet is indexed first. An empty query matches nothing and gets the chat
   * ready. Null when the timeline has no history of it.
   */
  async findInChat(request: {
    agentId: string;
    query: string;
    cursor?: number;
    anyAccent?: boolean;
  }): Promise<{ head: MessageSearchHead; page: SearchPage } | null> {
    const { agentId, cursor = 0 } = request;
    const pattern = findPattern(request.query, { anyAccent: request.anyAccent });
    const counts = new Map<HeldMessage, number>();
    let chat: HeldChat | undefined;
    for (;;) {
      const state = this.indexer.syncAgent(agentId, SLICE_BUDGET_MS);
      if (state === "missing") return null;
      if (state === "current") {
        // No await from the sync to the answer, so the page and its head are one state of the
        // history. After a turn of the event loop the page is made again, from the counts so far.
        const scope = this.indexer.scope(agentId)!;
        chat = this.chatText.read(scope, chat);
        const page = pattern
          ? this.countPage(chat, pattern, cursor, counts)
          : new SearchPageBuilder(cursor).page(false);
        if (page) {
          return { head: { epoch: scope.epoch, retirementCount: scope.retirementCount }, page };
        }
      }
      // One turn each, so searches that wait together hold the event loop no longer than one does.
      this.findTurn = this.findTurn.then(() => nextTurn());
      await this.findTurn;
      this.assertOpen();
    }
  }

  /** One query on the search thread, which a closed search never starts again. */
  private async query<M extends keyof MessageSearchQueries>(
    method: M,
    ...args: Parameters<MessageSearchQueries[M]>
  ): Promise<ReturnType<MessageSearchQueries[M]>> {
    this.assertOpen();
    const answer = await this.thread.run(method, ...args);
    this.assertOpen();
    return answer;
  }

  private async nextTurn(): Promise<void> {
    await nextTurn();
    this.assertOpen();
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("Search is not available on this host");
  }

  /**
   * One page of a chat's matches, or null when a slice of time was not enough. `counts` keeps what
   * was counted, and every call counts at least one message more, so a chat that is written to all
   * the time gets its page too.
   */
  private countPage(
    chat: HeldChat,
    pattern: RegExp,
    cursor: number,
    counts: Map<HeldMessage, number>,
  ): SearchPage | null {
    const deadline = performance.now() + FIND_SLICE_MS;
    const builder = new SearchPageBuilder(cursor);
    let late = false;
    for (const message of chat.messages.values()) {
      let count = counts.get(message);
      if (count === undefined) {
        if (late) return null;
        count = this.countInMessage(chat.scope.agentId, message, pattern);
        counts.set(message, count);
        late = performance.now() >= deadline;
      }
      if (!builder.add(message.seqEnd, message.role, count)) return builder.page(true);
    }
    return builder.page(false);
  }

  /** Matches in one message, never across two blocks of a reply. */
  private countInMessage(agentId: string, message: HeldMessage, pattern: RegExp): number {
    const { text } = message;
    let count = 0;
    let next = 0;
    pattern.lastIndex = 0;
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      if (message.role === "assistant" && match[0].includes("\n")) {
        const breaks = (message.blockBreaks ??= this.indexer.readBlockBreaks(
          agentId,
          message.seqStart,
        ));
        while (breaks[next] < match.index) next += 1;
        if (breaks[next] < pattern.lastIndex) {
          // Too few words are left in this block for another match, so go on in the next one.
          pattern.lastIndex = breaks[next] + 1;
          continue;
        }
      }
      count += 1;
    }
    return count;
  }

  /** Target side: how far the copy `sourceServerId` pushed here goes. */
  copyState(sourceServerId: string): MessageCopyState {
    return readCopyState(this.store, sourceServerId);
  }

  /** Target side: takes one push of `sourceServerId`'s copy. */
  applyCopy(sourceServerId: string, put: AgentMessagesCopyPut): { full: boolean } {
    return takeCopy(this.store, sourceServerId, put);
  }

  /**
   * Source side: brings the target's copy up to date, when this host names a target and anything
   * changed since the last push (or a while passed). Throws when the target cannot be reached.
   */
  async pushCopy(): Promise<void> {
    const copies = this.deps.copies;
    const targetServerId = copies ? await copies.targetServerId() : null;
    if (!copies || !targetServerId) return;
    const context = await this.loadContext();
    const local = this.store.scopes();
    const chats = [...local.keys()].flatMap((agentId) => {
      const record = context.chats.get(agentId);
      const chat = record ? this.localChat(record, context) : null;
      return chat ? [withHash(chat)] : [];
    });
    const digest = createHash("sha1").update(targetServerId);
    for (const scope of local.values()) digest.update(JSON.stringify(scope));
    for (const chat of chats) digest.update(chat.hash);
    const signature = digest.digest("base64url");
    const last = this.lastCopy;
    if (last?.signature === signature && Date.now() - last.at < COPY_RECHECK_MS) return;

    const { full } = await copies.useTarget(targetServerId, (target) =>
      sendCopy({ store: this.store, chats, target }),
    );
    if (full && !last?.full) {
      this.deps.logger.warn(
        { targetServerId },
        "The search index on the copy's host reached its size limit; messages are no longer copied",
      );
    }
    this.lastCopy = { signature, at: Date.now(), full };
  }

  /** The chat as search shows it. Internal chats never get here. */
  private localChat(record: AgentRow, context: SearchContext): CopiedChatFields {
    const workspace = record.workspaceId ? context.workspaces.get(record.workspaceId) : undefined;
    const project = workspace?.projectId ? context.projects.get(workspace.projectId) : undefined;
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
    const [chats, workspaces, projects] = await Promise.all([
      this.deps.agentStorage.listRows({ includeArchived: true }),
      this.deps.listWorkspaces(),
      this.deps.listProjects(),
    ]);
    return {
      chats: new Map(chats.filter((chat) => !chat.internal).map((chat) => [chat.id, chat])),
      workspaces: new Map(workspaces.map((workspace) => [workspace.workspaceId, workspace])),
      projects: new Map(projects.map((project) => [project.projectId, project])),
    };
  }

  private async importHistory(agentId: string): Promise<void> {
    await readHistoryInBackground(agentId, {
      agentManager: this.deps.agentManager,
      agentStorage: this.deps.agentStorage,
      purpose: "history",
      logger: this.deps.logger,
    });
  }

  private schedule(delayMs: number): void {
    if (this.closed) return;
    this.timer = setTimeout(() => void this.tick(), delayMs);
    this.timer.unref?.();
  }

  private scheduleCopy(delayMs: number): void {
    if (this.closed) return;
    this.copyTimer = setTimeout(() => void this.copyTick(), delayMs);
    this.copyTimer.unref?.();
  }

  private async copyTick(): Promise<void> {
    let delay = COPY_POLL_MS;
    try {
      await this.pushCopy();
    } catch (error) {
      // A sleeping or unreachable target is the normal case for a while; try again later.
      if (!this.closed) this.deps.logger.debug({ err: error }, "Could not push the search copy");
      delay = COPY_RETRY_MS;
    } finally {
      this.scheduleCopy(delay);
    }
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

/** A chat's own fields, from this host's records or as another host sent them. */
type SearchChat = CopiedChatFields;

interface SearchContext {
  chats: Map<string, AgentRow>;
  workspaces: Map<string, PersistedWorkspaceRecord>;
  projects: Map<string, PersistedProjectRecord>;
}

function toResult(input: {
  chat: SearchChat;
  hit: BestHit;
  moreCount: number;
}): MessageSearchResult {
  const { hit } = input;
  return {
    ...input.chat,
    hit: {
      head: { epoch: hit.epoch, retirementCount: hit.retirementCount },
      seq: hit.seqEnd,
      role: hit.role,
      at: hit.at,
      snippet: hit.snippet.text,
      ranges: hit.snippet.ranges,
    },
    moreCount: input.moreCount,
  };
}

function toDocFilter(filter: SearchFilter): DocFilter {
  return {
    ...(filter.author ? { role: filter.author } : {}),
    ...(filter.since ? { since: filter.since } : {}),
    ...(filter.until ? { until: filter.until } : {}),
  };
}

/** The chat passes every filter on its own fields. */
function matchesFilter(chat: SearchChat, filter: SearchFilter): boolean {
  if (filter.archived === "hide" && chat.archivedAt) return false;
  if (filter.archived === "only" && !chat.archivedAt) return false;
  if (filter.providers?.length && !filter.providers.includes(chat.provider)) return false;
  if (
    filter.projectIds?.length &&
    !(chat.projectId && filter.projectIds.includes(chat.projectId))
  ) {
    return false;
  }
  if (filter.statuses?.length && !filter.statuses.includes(chat.status)) return false;
  return Object.entries(filter.labels ?? {}).every(([key, value]) => chat.labels[key] === value);
}
