import { z } from "zod";

// Fork-only (docs/spend.md). What each chat spent, from the running cost total its provider
// reports. The ledger turns totals into amounts added, keeps them in time buckets, and answers
// "how much in this range". It does no I/O: the tracker feeds it and saves it.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Minute buckets this young stay; older ones merge into hour buckets. */
export const ROLLUP_AFTER_MS = 2 * DAY_MS;
/** Buckets older than this are dropped. */
export const KEEP_MS = 35 * DAY_MS;

const agentSpendSchema = z.object({
  /** The last running total the provider reported; absent until the first real one. */
  lastTotalUsd: z.number().optional(),
  workspaceId: z.string().optional(),
  /** When the spend warning last fired for this chat, ms. */
  warnedAt: z.number().optional(),
  /** When the chat last reported or finished a turn, ms. Used to drop chats gone quiet. */
  lastSeenAt: z.number(),
  /** [bucket start ms, dollars added]: minute buckets for 2 days, hour buckets after. */
  buckets: z.array(z.tuple([z.number(), z.number()])),
  /** Hour starts in which the chat finished a turn while its provider had never reported a cost. */
  unknownHours: z.array(z.number()),
});

export const spendFileSchema = z.object({
  version: z.literal(1),
  /** When this ledger first ran, ms. A chat older than that gets its first total as a base. */
  startedAt: z.number(),
  agents: z.record(z.string(), agentSpendSchema),
});

export type SpendFile = z.infer<typeof spendFileSchema>;
type AgentSpend = z.infer<typeof agentSpendSchema>;

export interface SpendRange {
  todayUsd: number;
  weekUsd: number;
}

export class SpendLedger {
  private readonly data: SpendFile;

  constructor(data: SpendFile | null, nowMs: number) {
    this.data = data ?? { version: 1, startedAt: nowMs, agents: {} };
  }

  toJSON(): SpendFile {
    return this.data;
  }

  /**
   * Takes a running cost total the provider reported and returns the dollars it added. The rule:
   * - a missing or zero total counts nothing (a crashed Claude run reports zero);
   * - a total below the last one is a reset (new session, compaction, restart): it all counts;
   * - otherwise the difference counts;
   * - the first total of a chat older than the ledger is its base and counts nothing, so an old
   *   chat's whole history never lands on one minute.
   * A reset the provider hides (a new count that grows past the old one before we see it) is
   * counted from the old total: the ledger may under-count, never count twice.
   */
  observeTotal(input: {
    agentId: string;
    totalUsd: number | undefined;
    nowMs: number;
    createdAtMs: number;
    workspaceId?: string;
  }): number {
    const total = input.totalUsd;
    if (total === undefined || !Number.isFinite(total) || total <= 0) return 0;
    const entry = this.entry(input.agentId, input.nowMs, input.workspaceId);
    const previous = entry.lastTotalUsd;
    entry.lastTotalUsd = total;
    let added: number;
    if (previous === undefined) added = input.createdAtMs < this.data.startedAt ? 0 : total;
    else if (total < previous) added = total;
    else added = total - previous;
    // A cost is known now; earlier turns marked unknown were only waiting for it.
    entry.unknownHours = [];
    if (added <= 0) return 0;
    const bucket = Math.floor(input.nowMs / MINUTE_MS) * MINUTE_MS;
    const last = entry.buckets.at(-1);
    if (last && last[0] === bucket) last[1] += added;
    else entry.buckets.push([bucket, added]);
    return added;
  }

  /** A turn ended. A chat whose provider never reported a cost is marked unknown for the hour. */
  observeTurnEnd(input: { agentId: string; nowMs: number; workspaceId?: string }): void {
    const entry = this.entry(input.agentId, input.nowMs, input.workspaceId);
    if (entry.lastTotalUsd !== undefined) return;
    const hour = Math.floor(input.nowMs / HOUR_MS) * HOUR_MS;
    if (entry.unknownHours.at(-1) !== hour) entry.unknownHours.push(hour);
  }

  /** What the chat added since `sinceMs`. */
  spentSince(agentId: string, sinceMs: number): number {
    const entry = this.data.agents[agentId];
    if (!entry) return 0;
    let sum = 0;
    for (const [start, usd] of entry.buckets) if (start >= sinceMs) sum += usd;
    return sum;
  }

  warnedAt(agentId: string): number | undefined {
    return this.data.agents[agentId]?.warnedAt;
  }

  markWarned(agentId: string, nowMs: number): void {
    const entry = this.data.agents[agentId];
    if (entry) entry.warnedAt = nowMs;
  }

  /** Every chat that spent since `weekStartMs`, with its today and week amounts. */
  report(input: { todayStartMs: number; weekStartMs: number }): {
    chats: Array<{ agentId: string; workspaceId?: string } & SpendRange>;
    unknownToday: number;
    unknownWeek: number;
  } {
    const chats: Array<{ agentId: string; workspaceId?: string } & SpendRange> = [];
    let unknownToday = 0;
    let unknownWeek = 0;
    for (const [agentId, entry] of Object.entries(this.data.agents)) {
      let todayUsd = 0;
      let weekUsd = 0;
      for (const [start, usd] of entry.buckets) {
        if (start >= input.weekStartMs) weekUsd += usd;
        if (start >= input.todayStartMs) todayUsd += usd;
      }
      if (weekUsd > 0 || todayUsd > 0) {
        chats.push({ agentId, workspaceId: entry.workspaceId, todayUsd, weekUsd });
      }
      // An hour bucket counts when it overlaps the range, so a turn late in the hour before
      // midnight is not lost from today.
      if (entry.unknownHours.some((hour) => hour + HOUR_MS > input.todayStartMs)) unknownToday++;
      if (entry.unknownHours.some((hour) => hour + HOUR_MS > input.weekStartMs)) unknownWeek++;
    }
    return { chats, unknownToday, unknownWeek };
  }

  /** Merges old minute buckets into hours and drops what is past keeping. True if it changed. */
  compact(nowMs: number): boolean {
    let changed = false;
    const rollupBefore = nowMs - ROLLUP_AFTER_MS;
    const dropBefore = nowMs - KEEP_MS;
    for (const [agentId, entry] of Object.entries(this.data.agents)) {
      const next: Array<[number, number]> = [];
      for (const [start, usd] of entry.buckets) {
        if (start < dropBefore) {
          changed = true;
          continue;
        }
        const key = start < rollupBefore ? Math.floor(start / HOUR_MS) * HOUR_MS : start;
        if (key !== start) changed = true;
        const last = next.at(-1);
        if (last && last[0] === key) last[1] += usd;
        else next.push([key, usd]);
      }
      entry.buckets = next;
      const unknownHours = entry.unknownHours.filter((hour) => hour >= dropBefore);
      if (unknownHours.length !== entry.unknownHours.length) changed = true;
      entry.unknownHours = unknownHours;
      if (entry.buckets.length === 0 && entry.unknownHours.length === 0) {
        if (entry.lastSeenAt < dropBefore) {
          delete this.data.agents[agentId];
          changed = true;
        }
      }
    }
    return changed;
  }

  private entry(agentId: string, nowMs: number, workspaceId: string | undefined): AgentSpend {
    let entry = this.data.agents[agentId];
    if (!entry) {
      entry = { lastSeenAt: nowMs, buckets: [], unknownHours: [] };
      this.data.agents[agentId] = entry;
    }
    entry.lastSeenAt = nowMs;
    if (workspaceId) entry.workspaceId = workspaceId;
    return entry;
  }
}
