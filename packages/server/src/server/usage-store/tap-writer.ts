import { pathToFileURL } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import type { UsageTapCount } from "@getpaseo/protocol/usage-store/schemas";
import { loadDatabaseSync, storeHourLabel } from "./sqlite.js";

const HOUR_MS = 3_600_000;
/** The app drops a batch it cannot send, so an older hour only comes from a wrong clock. */
const MAX_AGE_MS = 7 * 24 * HOUR_MS;
/** The write runs on the daemon's thread; a busy store waits at most this long, then retries. */
const BUSY_TIMEOUT_MS = 250;
const RETRY_MS = 5_000;
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

interface PendingTap {
  hour: string;
  event: string;
  platform: string;
  form: string;
  count: number;
}

export interface UsageTapWriterOptions {
  now?: () => number;
  retryMs?: number;
}

/** Busy and locked mean the collector is writing; anything else will not get better by waiting. */
function isBusyError(error: unknown): boolean {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return code === SQLITE_BUSY || code === SQLITE_LOCKED;
}

/**
 * Adds the owner's taps to the usage store's `taps` table: one row per hour, event name, platform
 * and form, holding a count. It never creates the file or the table: a host without the store, or
 * a store whose collector has not added the table yet, drops the taps. The collector writes the
 * same file, so each write is one short transaction; taps that find the store busy wait here for
 * the next try. See docs/usage-page.md.
 */
export class UsageTapWriter {
  private readonly pending = new Map<string, PendingTap>();
  private retryTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly path: string,
    private readonly options: UsageTapWriterOptions = {},
  ) {}

  /** Adds a batch and writes it. Returns how many taps were kept for the store. */
  record(taps: readonly UsageTapCount[]): number {
    const nowMs = (this.options.now ?? Date.now)();
    let accepted = 0;
    for (const tap of taps) {
      if (!(tap.hourMs >= nowMs - MAX_AGE_MS && tap.hourMs <= nowMs + HOUR_MS)) continue;
      const hour = storeHourLabel(tap.hourMs);
      const key = `${hour}|${tap.event}|${tap.platform}|${tap.form}`;
      const entry = this.pending.get(key);
      if (entry) entry.count += tap.count;
      else {
        const { event, platform, form, count } = tap;
        this.pending.set(key, { hour, event, platform, form, count });
      }
      accepted += tap.count;
    }
    return this.flush() === "dropped" ? 0 : accepted;
  }

  close(): void {
    clearTimeout(this.retryTimer ?? undefined);
    this.retryTimer = null;
  }

  private flush(): "written" | "waiting" | "dropped" | "empty" {
    if (this.pending.size === 0) return "empty";
    const db = this.open();
    if (!db) {
      this.pending.clear();
      return "dropped";
    }
    try {
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
      const table = db
        .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'taps'")
        .get();
      if (!table) {
        this.pending.clear();
        return "dropped";
      }
      this.write(db);
      this.pending.clear();
      return "written";
    } catch (error) {
      if (!isBusyError(error)) {
        this.pending.clear();
        throw error;
      }
      this.retryLater();
      return "waiting";
    } finally {
      db.close();
    }
  }

  /** Opens the file for writing; `mode=rw` refuses to create it. Null when it is missing. */
  private open(): DatabaseSync | null {
    const url = pathToFileURL(this.path);
    url.searchParams.set("mode", "rw");
    const Database = loadDatabaseSync();
    try {
      return new Database(url);
    } catch {
      return null;
    }
  }

  private write(db: DatabaseSync): void {
    db.exec("BEGIN IMMEDIATE");
    try {
      const upsert = db.prepare(
        `INSERT INTO taps (hour, event, platform, form, count) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (hour, event, platform, form) DO UPDATE SET count = count + excluded.count`,
      );
      for (const tap of this.pending.values()) {
        upsert.run(tap.hour, tap.event, tap.platform, tap.form, tap.count);
      }
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  private retryLater(): void {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      try {
        this.flush();
      } catch {
        // Not busy: the taps were dropped, as a batch the app could not send is.
      }
    }, this.options.retryMs ?? RETRY_MS);
    this.retryTimer.unref?.();
  }
}
