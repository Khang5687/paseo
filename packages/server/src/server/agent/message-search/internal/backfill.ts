import type { Logger } from "pino";
import type { StoredAgentRecord } from "../../agent-storage.js";

/**
 * Providers whose old history is read from their own files on disk, so reading it costs no model
 * tokens. Other providers' old chats stay unsearched until they are opened.
 */
const BACKFILL_PROVIDERS: Record<string, true> = { claude: true, codex: true, omp: true };

/** Reading stops once the index file passes this size, until the owner raises it. */
export const INDEX_SIZE_LIMIT_BYTES = 1024 * 1024 * 1024;

export type BackfillState = "reading" | "done" | "off" | "size_limit";

export interface BackfillDeps {
  listRecords(): Promise<StoredAgentRecord[]>;
  /** Old chats already read, or tried and failed. */
  attempted(): ReadonlySet<string>;
  record(agentId: string, outcome: "imported" | "failed"): void;
  /** Reads a chat's provider history into the timeline. */
  importHistory(agentId: string): Promise<void>;
  /** True while any agent is running or starting, so reading waits. */
  isBusy(): boolean;
  enabled(): boolean;
  indexBytes(): number;
  logger: Logger;
}

/**
 * Reads old chats that predate the timeline into it, one at a time and only while no agent works,
 * so the index can hold them. Each chat is tried once.
 */
export class HistoryBackfill {
  private queue: string[] = [];
  private state: BackfillState = "reading";

  constructor(private readonly deps: BackfillDeps) {}

  getState(): BackfillState {
    return this.state;
  }

  /** Chats still waiting to be read. */
  pending(): number {
    return this.state === "reading" ? this.queue.length : 0;
  }

  /** Rebuilds the queue: stored chats of a supported provider with no history yet. */
  async plan(withHistory: ReadonlySet<string>): Promise<void> {
    const attempted = this.deps.attempted();
    const records = await this.deps.listRecords();
    this.queue = records
      .filter(
        (record) =>
          !record.internal &&
          record.persistence &&
          BACKFILL_PROVIDERS[record.provider] === true &&
          !withHistory.has(record.id) &&
          !attempted.has(record.id),
      )
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map((record) => record.id);
    this.refreshState();
  }

  /** Reads the next chat when allowed. True when one was read. */
  async step(): Promise<boolean> {
    this.refreshState();
    if (this.state !== "reading" || this.deps.isBusy()) return false;
    const agentId = this.queue.shift();
    if (agentId === undefined) {
      this.refreshState();
      return false;
    }
    try {
      await this.deps.importHistory(agentId);
      this.deps.record(agentId, "imported");
    } catch (error) {
      this.deps.logger.warn({ err: error, agentId }, "Could not read an old chat for search");
      this.deps.record(agentId, "failed");
    }
    this.refreshState();
    return true;
  }

  private refreshState(): void {
    if (!this.deps.enabled()) this.state = "off";
    else if (this.deps.indexBytes() >= INDEX_SIZE_LIMIT_BYTES) this.state = "size_limit";
    else this.state = this.queue.length > 0 ? "reading" : "done";
  }
}
