import { stat } from "node:fs/promises";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { USAGE_TAP_CHAT_OPENED } from "@getpaseo/protocol/usage-store/schemas";
import type {
  UsageStoreAmount,
  UsageStoreBreakdown,
  UsageStoreFailedRun,
  UsageStoreLimit,
  UsageStoreLimitValue,
  UsageStoreReport,
  UsageStoreRow,
  UsageStoreRunDay,
  UsageStoreSource,
  UsageStoreSplit,
  UsageStoreTapPeriod,
  UsageStoreTaps,
  UsageStoreWait,
} from "@getpaseo/protocol/usage-store/schemas";
import { computeLimitValue } from "./limit-value.js";
import { loadDatabaseSync } from "./sqlite.js";

/**
 * Reads the usage store: one SQLite file agent-home's `usage store` fills every hour with what
 * agents cost, their plan limits, their runs and the owner's questions. Read-only here; the only
 * table the daemon writes is `taps`, through `UsageTapWriter`. Its tables are the contract in
 * docs/usage-page.md.
 */

export function resolveUsageStorePath(injected: string | undefined): string {
  return (
    injected ??
    process.env.PASEO_USAGE_DB ??
    join(homedir(), ".local", "state", "agent-home", "usage", "usage.db")
  );
}

export interface UsageStoreRange {
  todayStartMs: number;
  weekStartMs: number;
  monthStartMs: number;
  /** Local midnights of the days the Runs tab shows, oldest first. */
  dayStartsMs: readonly number[];
  nowMs: number;
  /** The device's IANA time zone for the taps' time of day; UTC when absent or unknown. */
  timeZone?: string;
}

const SPLITS: readonly UsageStoreSplit[] = ["tool", "project", "agent", "model", "account"];
const LONGEST_WAITS = 10;
/** The longest range on the "What 1% buys" card and the week before it that it is compared with. */
const LIMIT_VALUE_MS = 14 * 24 * 3_600_000;

type Row = Record<string, SQLInputValue>;

/**
 * The bound a stored time is compared with. Stored hours read `2026-12-12T18:00Z`; an ISO bound
 * with seconds sorts so that an hour counts in a period when it starts inside it, also when the
 * period starts on a half hour.
 */
function isoBound(ms: number): string {
  return new Date(ms).toISOString();
}

function text(value: SQLInputValue | undefined): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return String(value);
}

function num(value: SQLInputValue | undefined): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return 0;
}

function emptyAmount(): UsageStoreAmount {
  return { costUsd: 0, requests: 0, tokens: 0 };
}

function addTo(target: UsageStoreAmount, amount: UsageStoreAmount): void {
  target.costUsd += amount.costUsd;
  target.requests += amount.requests;
  target.tokens += amount.tokens;
}

const RECENT_PERIODS = ["today", "week", "month"] as const;
const TOKENS_SQL = "input + output + cache_read + cache_write";
const GROUP_SQL = "GROUP BY tool, project, agent, model, account";

/**
 * Folds grouped spend rows into a period's total and its five splits. `prefix` picks the period's
 * columns; a key with nothing in this period is left out, so it never shows as a $0 row.
 */
function foldBreakdown(rows: readonly Row[], prefix: string): UsageStoreBreakdown {
  const total = emptyAmount();
  const splits = new Map<UsageStoreSplit, Map<string, UsageStoreRow>>(
    SPLITS.map((split) => [split, new Map()]),
  );
  for (const row of rows) {
    const amount: UsageStoreAmount = {
      costUsd: num(row[`${prefix}cost`]),
      requests: num(row[`${prefix}requests`]),
      tokens: num(row[`${prefix}tokens`]),
    };
    if (amount.costUsd === 0 && amount.requests === 0 && amount.tokens === 0) continue;
    addTo(total, amount);
    for (const split of SPLITS) {
      const key = text(row[split]);
      const byKey = splits.get(split)!;
      let entry = byKey.get(key);
      if (!entry) {
        entry = { key, ...emptyAmount() };
        byKey.set(key, entry);
      }
      addTo(entry, amount);
    }
  }
  const sorted = (split: UsageStoreSplit) => [...splits.get(split)!.values()].sort(byCostDesc);
  return {
    total,
    tool: sorted("tool"),
    project: sorted("project"),
    agent: sorted("agent"),
    model: sorted("model"),
    account: sorted("account"),
  };
}

function byCostDesc(a: UsageStoreRow, b: UsageStoreRow): number {
  return b.costUsd - a.costUsd || b.tokens - a.tokens || a.key.localeCompare(b.key);
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Adds grouped spend rows into `groups`, one entry per tool, project, agent, model and account. */
function mergeGroups(groups: Map<string, Row>, rows: readonly Row[]): void {
  for (const row of rows) {
    const key = SPLITS.map((split) => text(row[split])).join("\u0000");
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { ...row });
      continue;
    }
    group.requests = num(group.requests) + num(row.requests);
    group.tokens = num(group.tokens) + num(row.tokens);
    group.cost = num(group.cost) + num(row.cost);
  }
}

/** The hour of day (0-23) in `timeZone` of a stored hour; UTC when the zone is unknown. */
function hourOfDayIn(timeZone: string | undefined): (ms: number) => number {
  let format: Intl.DateTimeFormat | null = null;
  if (timeZone) {
    try {
      format = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" });
    } catch {
      // An unknown zone name throws RangeError: read the hours as UTC.
    }
  }
  if (!format) return (ms) => new Date(ms).getUTCHours();
  const local = format;
  return (ms) => Number.parseInt(local.format(ms), 10) % 24;
}

/** Index of the last day that starts at or before `ms`, or -1 before the first. */
function dayIndexOf(dayStartsMs: readonly number[], ms: number): number {
  for (let i = dayStartsMs.length - 1; i >= 0; i -= 1) {
    if (ms >= dayStartsMs[i]!) return i;
  }
  return -1;
}

/** The 1st of the UTC month after `ms`. */
function nextUtcMonth(ms: number): number {
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

export class UsageStoreReader {
  /**
   * All time, kept until the file changes: it reads every hour ever stored (a year of busy hours
   * takes about a second), and the collector writes once an hour.
   */
  private allTime: { signature: string; breakdown: UsageStoreBreakdown } | null = null;
  private present = false;
  private watchTimer: NodeJS.Timeout | null = null;

  constructor(private readonly path: string) {}

  /** Whether the file was there at the last check. The page shows only while it is. */
  get available(): boolean {
    return this.present;
  }

  /**
   * Checks for the file now, then every `intervalMs`; `onChange` runs when it appears or goes
   * after the first check. The first check only sets the starting state: the daemon makes it
   * while it starts, before it accepts connections, so no client has the old value yet.
   */
  async watch(onChange: () => void, intervalMs = 60_000): Promise<void> {
    const check = async () => {
      const present = (await this.signature()) !== null;
      if (present === this.present) return;
      this.present = present;
      onChange();
    };
    this.watchTimer ??= setInterval(() => void check(), intervalMs);
    this.watchTimer.unref?.();
    this.present = (await this.signature()) !== null;
  }

  close(): void {
    clearInterval(this.watchTimer ?? undefined);
    this.watchTimer = null;
  }

  /** Null when the file is missing. Opens the file for this one read and closes it. */
  async report(range: UsageStoreRange): Promise<UsageStoreReport | null> {
    const signature = await this.signature();
    if (signature === null) return null;
    const Database = loadDatabaseSync();
    const db = new Database(this.path, { readOnly: true });
    try {
      // A busy writer holds the file for a moment each hour; wait for it instead of failing.
      db.exec("PRAGMA busy_timeout = 2000");
      const tables = this.tables(db);
      const recent = this.recentBreakdowns(db, tables, range);
      return {
        periods: { ...recent, all: await this.allTimeBreakdown(db, tables, signature, range) },
        limits: this.limits(db, tables),
        runs: this.runs(db, tables, range.dayStartsMs),
        waits: this.waits(db, tables, range),
        sources: this.sources(db, tables),
        taps: this.taps(db, tables, range),
        limitValue: this.limitValue(db, tables, range.nowMs),
      };
    } finally {
      db.close();
    }
  }

  /**
   * Changes whenever the collector writes: WAL mode writes the -wal file, a checkpoint the main
   * one. Null when the store file is missing.
   */
  private async signature(): Promise<string | null> {
    const [main, wal] = await Promise.all(
      [this.path, `${this.path}-wal`].map((file) => stat(file).catch(() => null)),
    );
    if (!main) return null;
    return [main, wal].map((entry) => (entry ? `${entry.mtimeMs}:${entry.size}` : "-")).join("|");
  }

  /** Tables present: a store an older collector wrote may lack some; those read as empty. */
  private tables(db: DatabaseSync): Set<string> {
    const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Row[];
    return new Set(rows.map((row) => text(row.name)));
  }

  /** Today, this week and this month in one grouped read from the earliest of their starts. */
  private recentBreakdowns(
    db: DatabaseSync,
    tables: Set<string>,
    range: UsageStoreRange,
  ): Pick<UsageStoreReport["periods"], (typeof RECENT_PERIODS)[number]> {
    let rows: Row[] = [];
    if (tables.has("spend")) {
      const sums = RECENT_PERIODS.map(
        (
          period,
        ) => `SUM(CASE WHEN hour >= $${period} THEN requests ELSE 0 END) AS ${period}_requests,
          SUM(CASE WHEN hour >= $${period} THEN ${TOKENS_SQL} ELSE 0 END) AS ${period}_tokens,
          SUM(CASE WHEN hour >= $${period} THEN cost_usd ELSE 0 END) AS ${period}_cost`,
      ).join(",\n");
      rows = db
        .prepare(
          `SELECT tool, project, agent, model, account, ${sums}
          FROM spend WHERE hour >= $from ${GROUP_SQL}`,
        )
        .all({
          today: isoBound(range.todayStartMs),
          week: isoBound(range.weekStartMs),
          month: isoBound(range.monthStartMs),
          from: isoBound(Math.min(range.todayStartMs, range.weekStartMs, range.monthStartMs)),
        }) as Row[];
    }
    return {
      today: foldBreakdown(rows, "today_"),
      week: foldBreakdown(rows, "week_"),
      month: foldBreakdown(rows, "month_"),
    };
  }

  /**
   * All time, read one UTC month at a time with a pause between months, so a long history never
   * holds the daemon for more than one month's read. Kept until the file changes.
   */
  private async allTimeBreakdown(
    db: DatabaseSync,
    tables: Set<string>,
    signature: string,
    range: UsageStoreRange,
  ): Promise<UsageStoreBreakdown> {
    if (this.allTime?.signature === signature) return this.allTime.breakdown;
    const groups = new Map<string, Row>();
    if (tables.has("spend")) {
      const select = `SELECT tool, project, agent, model, account, SUM(requests) AS requests,
          SUM(${TOKENS_SQL}) AS tokens, SUM(cost_usd) AS cost FROM spend`;
      const slice = db.prepare(`${select} WHERE hour >= ? AND hour < ? ${GROUP_SQL}`);
      const rest = db.prepare(`${select} WHERE hour >= ? ${GROUP_SQL}`);
      const first = db.prepare("SELECT MIN(hour) AS first FROM spend").get() as Row | undefined;
      let fromMs = Date.parse(text(first?.first));
      while (Number.isFinite(fromMs) && fromMs <= range.nowMs) {
        const toMs = nextUtcMonth(fromMs);
        mergeGroups(groups, slice.all(isoBound(fromMs), isoBound(toMs)) as Row[]);
        fromMs = toMs;
        await yieldToEventLoop();
      }
      // Hours after now, or every row when the first hour does not parse.
      mergeGroups(groups, rest.all(Number.isFinite(fromMs) ? isoBound(fromMs) : "") as Row[]);
    }
    const breakdown = foldBreakdown([...groups.values()], "");
    // A write between the slices leaves this read mixed; keep it only if the file never changed.
    if ((await this.signature()) === signature) this.allTime = { signature, breakdown };
    return breakdown;
  }

  private limits(db: DatabaseSync, tables: Set<string>): UsageStoreLimit[] {
    if (!tables.has("limits")) return [];
    const rows = db
      .prepare(
        `SELECT l.provider, l.account, l."window" AS win, l.used_pct, l.resets_at, l.at
        FROM limits l
        JOIN (SELECT provider, account, "window" AS win, MAX(at) AS newest
              FROM limits GROUP BY provider, account, "window") n
          ON l.provider = n.provider AND l.account = n.account AND l."window" = n.win
             AND l.at = n.newest
        ORDER BY l.provider, l.account, l."window"`,
      )
      .all() as Row[];
    return rows.map((row) => ({
      provider: text(row.provider),
      account: text(row.account),
      window: text(row.win),
      usedPct: num(row.used_pct),
      resetsAt: text(row.resets_at),
      at: text(row.at),
    }));
  }

  private limitValue(db: DatabaseSync, tables: Set<string>, nowMs: number): UsageStoreLimitValue[] {
    if (!tables.has("limits")) return [];
    const from = isoBound(nowMs - LIMIT_VALUE_MS);
    // A store from before plan names lacks the column.
    const hasPlan = db
      .prepare("SELECT 1 FROM pragma_table_info('limits') WHERE name = 'plan'")
      .get();
    const snapshots = db
      .prepare(
        `SELECT at, provider, account, ${hasPlan ? "plan" : "'' AS plan"}, "window" AS win, used_pct,
          resets_at FROM limits WHERE at >= ?`,
      )
      .all(from) as Row[];
    const spend = tables.has("spend")
      ? (db
          .prepare(
            `SELECT hour, model, account, SUM(cost_usd) AS cost FROM spend WHERE hour >= ?
            GROUP BY hour, model, account`,
          )
          .all(from) as Row[])
      : [];
    const runs = tables.has("runs")
      ? (db.prepare(`SELECT started, ended, model FROM runs WHERE ended >= ?`).all(from) as Row[])
      : [];
    return computeLimitValue(
      snapshots.map((row) => ({
        atMs: Date.parse(text(row.at)),
        provider: text(row.provider),
        account: text(row.account),
        plan: text(row.plan),
        window: text(row.win),
        usedPct: num(row.used_pct),
        resetsAtMs: Date.parse(text(row.resets_at)),
      })),
      spend.map((row) => ({
        hourMs: Date.parse(text(row.hour)),
        model: text(row.model),
        account: text(row.account),
        costUsd: num(row.cost),
      })),
      runs.map((row) => ({
        startedMs: Date.parse(text(row.started)),
        endedMs: Date.parse(text(row.ended)),
        model: text(row.model),
      })),
    );
  }

  private runs(
    db: DatabaseSync,
    tables: Set<string>,
    dayStartsMs: readonly number[],
  ): UsageStoreReport["runs"] {
    const days: UsageStoreRunDay[] = dayStartsMs.map((startMs) => ({
      startMs,
      runs: 0,
      failed: 0,
      failedRuns: [],
    }));
    const firstStart = dayStartsMs[0];
    if (!tables.has("runs") || firstStart === undefined) return { days, typicalRunS: null };
    const rows = db
      .prepare(
        `SELECT id, agent, model, job, outcome, started, duration_s FROM runs WHERE started >= ?`,
      )
      .all(isoBound(firstStart)) as Row[];
    const durations: number[] = [];
    for (const row of rows) {
      const startedMs = Date.parse(text(row.started));
      if (!Number.isFinite(startedMs)) continue;
      const day = days[dayIndexOf(dayStartsMs, startedMs)];
      if (!day) continue;
      const durationS = num(row.duration_s);
      day.runs += 1;
      durations.push(durationS);
      const outcome = text(row.outcome);
      // Not a failure: a finished run, one the owner or a script stopped, or no outcome recorded.
      if (outcome === "ok" || outcome === "cancelled" || outcome === "") continue;
      day.failed += 1;
      const failedRun: UsageStoreFailedRun = {
        id: text(row.id),
        agent: text(row.agent),
        job: text(row.job),
        model: text(row.model),
        outcome,
        started: text(row.started),
        durationS,
      };
      day.failedRuns.push(failedRun);
    }
    for (const day of days) day.failedRuns.sort((a, b) => b.durationS - a.durationS);
    return { days, typicalRunS: median(durations) };
  }

  /**
   * Questions that touched the days shown: answered in them, or still open. A wait's length is
   * its whole length (to now while open), so overlapping questions never add up.
   */
  private waits(
    db: DatabaseSync,
    tables: Set<string>,
    range: UsageStoreRange,
  ): UsageStoreReport["waits"] {
    const none = { answeredMedianS: null, open: 0, oldestOpenS: null, longest: [] };
    const fromMs = range.dayStartsMs[0];
    if (!tables.has("waits") || fromMs === undefined) return none;
    const rows = db
      .prepare(
        `SELECT project, question, agent, asked, answered FROM waits
        WHERE asked < ? AND (answered = '' OR answered >= ?)`,
      )
      .all(isoBound(range.nowMs), isoBound(fromMs)) as Row[];
    const answeredS: number[] = [];
    let open = 0;
    let oldestOpenS: number | null = null;
    const waits: UsageStoreWait[] = [];
    for (const row of rows) {
      const askedMs = Date.parse(text(row.asked));
      const answered = text(row.answered);
      const answeredMs = answered === "" ? range.nowMs : Date.parse(answered);
      if (!Number.isFinite(askedMs) || !Number.isFinite(answeredMs)) continue;
      const waitedS = Math.max(0, Math.min(answeredMs, range.nowMs) - askedMs) / 1000;
      if (answered === "") {
        open += 1;
        oldestOpenS = Math.max(oldestOpenS ?? 0, waitedS);
      } else {
        answeredS.push(waitedS);
      }
      waits.push({
        project: text(row.project),
        question: text(row.question),
        agent: text(row.agent),
        asked: text(row.asked),
        answered,
        waitedS,
      });
    }
    waits.sort((a, b) => b.waitedS - a.waitedS);
    return {
      answeredMedianS: median(answeredS),
      open,
      oldestOpenS,
      longest: waits.slice(0, LONGEST_WAITS),
    };
  }

  /**
   * The owner's taps: screens opened and every tap by hour of day for each period, and chats
   * opened on each requested day. A store without the `taps` table reads as no taps.
   */
  private taps(db: DatabaseSync, tables: Set<string>, range: UsageStoreRange): UsageStoreTaps {
    const emptyPeriod = (): UsageStoreTapPeriod => ({
      screens: [],
      hours: Array.from({ length: 24 }, () => 0),
    });
    const taps: UsageStoreTaps = {
      today: emptyPeriod(),
      week: emptyPeriod(),
      month: emptyPeriod(),
      all: emptyPeriod(),
      chatDays: range.dayStartsMs.map((startMs) => ({ startMs, chats: 0 })),
    };
    if (!tables.has("taps")) return taps;
    const bounds = {
      today: isoBound(range.todayStartMs),
      week: isoBound(range.weekStartMs),
      month: isoBound(range.monthStartMs),
    };
    const sums = RECENT_PERIODS.map(
      (period) => `SUM(CASE WHEN hour >= $${period} THEN count ELSE 0 END) AS ${period}`,
    ).join(", ");
    const screens = db
      .prepare(
        `SELECT event, ${sums}, SUM(count) AS "all" FROM taps
        WHERE event LIKE 'screen\\_%' ESCAPE '\\' GROUP BY event`,
      )
      .all(bounds) as Row[];
    for (const period of [...RECENT_PERIODS, "all"] as const) {
      taps[period].screens = screens
        .map((row) => ({ event: text(row.event), count: num(row[period]) }))
        .filter((entry) => entry.count > 0)
        .sort((a, b) => b.count - a.count || a.event.localeCompare(b.event));
    }

    const hourOfDay = hourOfDayIn(range.timeZone);
    const firstDay = range.dayStartsMs[0];
    const hours = db
      .prepare(
        `SELECT hour, SUM(count) AS count,
          SUM(CASE WHEN event = $chat THEN count ELSE 0 END) AS chats
        FROM taps GROUP BY hour`,
      )
      .all({ chat: USAGE_TAP_CHAT_OPENED }) as Row[];
    for (const row of hours) {
      const hour = text(row.hour);
      const ms = Date.parse(hour);
      if (!Number.isFinite(ms)) continue;
      const count = num(row.count);
      const local = hourOfDay(ms);
      taps.all.hours[local]! += count;
      for (const period of RECENT_PERIODS) {
        if (hour >= bounds[period]) taps[period].hours[local]! += count;
      }
      const chats = num(row.chats);
      if (chats > 0 && firstDay !== undefined && ms >= firstDay) {
        const day = taps.chatDays[dayIndexOf(range.dayStartsMs, ms)];
        if (day) day.chats += chats;
      }
    }
    return taps;
  }

  private sources(db: DatabaseSync, tables: Set<string>): UsageStoreSource[] {
    if (!tables.has("sources")) return [];
    const rows = db
      .prepare(`SELECT source, host, newest, collected, rows FROM sources ORDER BY source, host`)
      .all() as Row[];
    return rows.map((row) => ({
      source: text(row.source),
      host: text(row.host),
      newest: text(row.newest),
      collected: text(row.collected),
      rows: num(row.rows),
    }));
  }
}
