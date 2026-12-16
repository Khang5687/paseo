import type { DaemonDatabase } from "../../../database/index.js";
import {
  readTimelineMessageHeads,
  readTimelineMessages,
  type TimelineMessage,
  type TimelineMessageHead,
} from "../../timeline/index.js";
import { searchableBlocks } from "../../chat-search/index.js";
import type { IndexedMessage, IndexedScope, MessageSearchStore } from "./store.js";

const BATCH = 100;

/** The text search sees: a prompt as typed, a reply as the blocks chat find searches. */
function searchableText(message: TimelineMessage): string {
  const raw = message.text.replace(/\r/g, "");
  return message.role === "user" ? raw : searchableBlocks(raw).join("\n");
}

function toIndexed(message: TimelineMessage): IndexedMessage {
  return {
    seqStart: message.seqStart,
    seqEnd: message.seqEnd,
    role: message.role,
    at: message.timestamp,
    text: searchableText(message),
  };
}

export interface IndexProgress {
  /** Histories whose every message is in the index. */
  indexed: number;
  /** Histories the timeline holds. */
  total: number;
  /** Agent ids with a history, as of the last sync. */
  agentIds: ReadonlySet<string>;
}

/**
 * Follows the timeline database into the index. Each sync reads every root history's head, drops
 * histories that are gone, starts over on a replaced or rewound one, and indexes the messages that
 * took a source event since the last pass: new ones, and ones that grew while streaming. A pass is
 * saved batch by batch, so work stops at any batch and resumes there.
 */
export class MessageIndexer {
  private scopes: Map<string, IndexedScope> | null = null;
  private progress: IndexProgress = { indexed: 0, total: 0, agentIds: new Set() };

  constructor(
    private readonly timeline: DaemonDatabase,
    private readonly store: MessageSearchStore,
  ) {}

  getProgress(): IndexProgress {
    return this.progress;
  }

  /** Indexes for about `budgetMs`. True when the index holds every history as of this call. */
  sync(budgetMs: number): boolean {
    const deadline = performance.now() + budgetMs;
    const scopes = (this.scopes ??= this.store.scopes());
    const heads = this.timeline.read((sql) => readTimelineMessageHeads(sql));
    const live = new Set(heads.map((head) => head.agentId));
    for (const agentId of scopes.keys()) {
      if (live.has(agentId)) continue;
      this.store.removeAgent(agentId);
      scopes.delete(agentId);
    }
    let caughtUp = true;
    for (const head of heads) {
      if (isCurrent(scopes.get(head.agentId), head)) continue;
      if (performance.now() >= deadline || !this.indexHead(head, deadline)) {
        caughtUp = false;
        break;
      }
    }
    let indexed = 0;
    for (const head of heads) if (isCurrent(scopes.get(head.agentId), head)) indexed += 1;
    this.progress = { indexed, total: heads.length, agentIds: live };
    return caughtUp;
  }

  /** True when the head was indexed up to date before the deadline. */
  private indexHead(head: TimelineMessageHead, deadline: number): boolean {
    const scopes = this.scopes!;
    let scope = scopes.get(head.agentId);
    let reset = false;
    if (!scope || scope.epoch !== head.epoch || scope.retirementCount !== head.retirementCount) {
      scope = {
        agentId: head.agentId,
        epoch: head.epoch,
        retirementCount: head.retirementCount,
        syncedSeq: 0,
        targetSeq: head.nextSeq,
        cursor: -1,
      };
      reset = true;
    } else if (scope.cursor === -1) {
      scope = { ...scope, targetSeq: head.nextSeq };
    }
    for (;;) {
      const current: IndexedScope = scope;
      const messages = this.timeline.read((sql) =>
        readTimelineMessages(sql, {
          scopeId: head.scopeId,
          sinceSeq: current.syncedSeq,
          afterSeqStart: current.cursor,
          limit: BATCH,
        }),
      );
      const done = messages.length < BATCH;
      scope = done
        ? { ...current, syncedSeq: current.targetSeq, cursor: -1 }
        : { ...current, cursor: messages.at(-1)!.seqStart };
      this.store.saveBatch({ scope, reset, messages: messages.map(toIndexed) });
      scopes.set(head.agentId, scope);
      reset = false;
      if (done) return isCurrent(scope, head);
      if (performance.now() >= deadline) return false;
    }
  }
}

function isCurrent(scope: IndexedScope | undefined, head: TimelineMessageHead): boolean {
  return (
    scope !== undefined &&
    scope.cursor === -1 &&
    scope.epoch === head.epoch &&
    scope.retirementCount === head.retirementCount &&
    scope.syncedSeq === head.nextSeq
  );
}
