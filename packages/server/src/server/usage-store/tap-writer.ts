import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type { UsageTapCount } from "@getpaseo/protocol/usage-store/schemas";
import { storeHourLabel } from "./sqlite.js";

const HOUR_MS = 3_600_000;
/** The app drops a batch it cannot send, so an older hour only comes from a wrong clock. */
const MAX_AGE_MS = 7 * 24 * HOUR_MS;
/** A write that finds the store busy waits this long, then retries. */
const BUSY_TIMEOUT_MS = 250;
const RETRY_MS = 5_000;

/**
 * Runs in a worker for one batch. Its commit, and the checkpoint SQLite runs when the last
 * connection to a WAL store closes, sync the file, which takes seconds while the disk is busy.
 * `mode=rw` in the URL refuses to create a missing file. Busy and locked mean the collector is
 * writing; anything else will not get better by waiting.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

function open() {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  try {
    return new DatabaseSync(new URL(workerData.url));
  } catch {
    return null;
  }
}

function write(db) {
  db.exec("PRAGMA busy_timeout = " + workerData.busyTimeoutMs);
  const table = db
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'taps'")
    .get();
  if (!table) return "dropped";
  db.exec("BEGIN IMMEDIATE");
  const upsert = db.prepare(
    "INSERT INTO taps (hour, event, platform, form, count) VALUES (?, ?, ?, ?, ?) " +
      "ON CONFLICT (hour, event, platform, form) DO UPDATE SET count = count + excluded.count",
  );
  for (const tap of workerData.taps) {
    upsert.run(tap.hour, tap.event, tap.platform, tap.form, tap.count);
  }
  db.exec("COMMIT");
  return "written";
}

const db = open();
let result = "dropped";
if (db) {
  try {
    result = write(db);
  } catch (error) {
    if (error.errcode !== SQLITE_BUSY && error.errcode !== SQLITE_LOCKED) throw error;
    result = "busy";
  } finally {
    // Closing rolls back what was not committed.
    db.close();
  }
}
parentPort.postMessage(result);
`;

type WriteResult = "written" | "busy" | "dropped";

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

function writeInWorker(path: string, taps: readonly PendingTap[]): Promise<WriteResult> {
  const url = pathToFileURL(path);
  url.searchParams.set("mode", "rw");
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      // The source is plain CommonJS, so it takes none of the parent's flags.
      execArgv: [],
      workerData: { url: url.href, taps, busyTimeoutMs: BUSY_TIMEOUT_MS },
      // Node 22 prints an experimental warning when the worker loads node:sqlite.
      stderr: true,
    });
    worker.stderr.resume();
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`Usage tap worker exited with ${code}`)));
    worker.unref();
  });
}

/**
 * Adds the owner's taps to the usage store's `taps` table: one row per hour, event name, platform
 * and form, holding a count. It never creates the file or the table: a host without the store, or
 * a store whose collector has not added the table yet, drops the taps. The collector writes the
 * same file, so each write is one short transaction; taps that find the store busy wait here for
 * the next try. Writes run off the daemon's thread, one at a time. See docs/usage-page.md.
 */
export class UsageTapWriter {
  private readonly pending = new Map<string, PendingTap>();
  private retryTimer: NodeJS.Timeout | null = null;
  private closed = false;
  private lastWrite: Promise<WriteResult> = Promise.resolve("written");

  constructor(
    private readonly path: string,
    private readonly options: UsageTapWriterOptions = {},
  ) {}

  /** Adds a batch and writes it. Returns how many taps were kept for the store. */
  async record(taps: readonly UsageTapCount[]): Promise<number> {
    const nowMs = (this.options.now ?? Date.now)();
    let accepted = 0;
    for (const tap of taps) {
      if (!(tap.hourMs >= nowMs - MAX_AGE_MS && tap.hourMs <= nowMs + HOUR_MS)) continue;
      const hour = storeHourLabel(tap.hourMs);
      const { event, platform, form, count } = tap;
      this.keep({ hour, event, platform, form, count });
      accepted += tap.count;
    }
    if (accepted === 0) return 0;
    return (await this.flush()) === "dropped" ? 0 : accepted;
  }

  /** Waits for the write under way. Taps that find the store busy now are lost. */
  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.retryTimer ?? undefined);
    this.retryTimer = null;
    // Its `record` call reports an error.
    await this.lastWrite.catch(() => {});
  }

  private keep(tap: PendingTap): void {
    const key = `${tap.hour}|${tap.event}|${tap.platform}|${tap.form}`;
    const entry = this.pending.get(key);
    if (entry) entry.count += tap.count;
    else this.pending.set(key, tap);
  }

  private flush(): Promise<WriteResult> {
    const previous = this.lastWrite;
    this.lastWrite = previous
      .catch(() => "dropped" as const)
      .then(() => this.writePending(previous));
    return this.lastWrite;
  }

  private async writePending(previous: Promise<WriteResult>): Promise<WriteResult> {
    // The write before this one took these taps too.
    if (this.pending.size === 0) return previous;
    const taps = [...this.pending.values()];
    this.pending.clear();
    const result = await writeInWorker(this.path, taps);
    if (result === "busy") {
      for (const tap of taps) this.keep(tap);
      this.retryLater();
    }
    return result;
  }

  private retryLater(): void {
    if (this.retryTimer || this.closed) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      // Not busy: the taps were dropped, as a batch the app could not send is.
      this.flush().catch(() => {});
    }, this.options.retryMs ?? RETRY_MS);
    this.retryTimer.unref?.();
  }
}
