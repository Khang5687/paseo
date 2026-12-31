import { Worker } from "node:worker_threads";
import type { Logger } from "pino";

const BUSY_TIMEOUT_MS = 5000;
const SYNC_INTERVAL_MS = 1000;
const CHECKPOINT_AFTER_MS = 5 * 60_000;
const CHECKPOINT_AFTER_PAGES = 4000;
/** The disk is quiet when for `QUIET_MS` no sync took longer than `QUICK_SYNC_MS`. */
const QUICK_SYNC_MS = 20;
const QUIET_MS = 10_000;
/** Below the page count at which the daemon thread would checkpoint by itself. */
const CHECKPOINT_ON_BUSY_DISK_AFTER_PAGES = 12_000;
const MAX_BACKOFF_MS = 30_000;
const DEGRADED_FAILURE_THRESHOLD = 5;
const STOP_TIMEOUT_MS = 2000;
const CHECKPOINTER_PRAGMAS = "PRAGMA synchronous = NORMAL; PRAGMA checkpoint_fullfsync = ON";

const RUNNING = 0;
const STOPPING = 1;
const STOPPED = 1;

type WorkerMessage =
  | {
      kind: "failed";
      error: string;
      consecutiveFailures: number;
      nextRetryMs: number;
      degraded: boolean;
      enteredDegraded: boolean;
    }
  | {
      kind: "recovered";
      previousFailures: number;
      wasDegraded: boolean;
    }
  | {
      kind: "fatal";
      error: string;
    };

/**
 * Runs in the worker. It sleeps on the shared state, so `stop` wakes it at once, and needs no
 * event loop: a sync or a checkpoint is one synchronous call. Transient errors back off up to
 * `maxBackoffMs` and keep retrying instead of exiting permanently, resetting backoff on recovery.
 *
 * `data_version` changes when another connection commits. The WAL holds a number of pages when the
 * frame of that number carries the salt of the WAL's header: frames left from before the last
 * restart carry an older one (https://sqlite.org/fileformat2.html#walformat). SQLite takes no
 * locks on the WAL file, so closing this descriptor drops none.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs");
const state = new Int32Array(workerData.state);
let connection;
let wal;
let frameSize = 0;
let syncedVersion;
let checkpointedVersion;
let pendingSince;
let wasDue = false;
let slowSyncAt;
let quiet = false;

function saltAt(position) {
  const salt = Buffer.alloc(8);
  return fs.readSync(wal, salt, 0, 8, position) === 8 ? salt : null;
}

function holds(pages) {
  const salt = saltAt(32 + (pages - 1) * frameSize + 8);
  return salt !== null && salt.equals(saltAt(16));
}

function syncWal(due) {
  const startedAt = performance.now();
  if (due) {
    // What the daemon thread will wait for: SQLite syncs the header with fsync, which also takes
    // the new modification time to the disk.
    const now = new Date();
    fs.futimesSync(wal, now, now);
    fs.fsyncSync(wal);
  } else {
    fs.fdatasyncSync(wal);
  }
  const endedAt = performance.now();
  if (!due) return;
  if (endedAt - startedAt > workerData.quickSyncMs) slowSyncAt = endedAt;
  quiet = endedAt - slowSyncAt >= workerData.quietMs;
}

function keepOnDisk() {
  const version = connection.prepare("PRAGMA data_version").get().data_version;
  if (version === checkpointedVersion) return;
  pendingSince ??= performance.now();
  const due =
    performance.now() - pendingSince >= workerData.checkpointAfterMs ||
    holds(workerData.checkpointAfterPages);
  if (due && !wasDue) {
    // Earlier syncs say nothing about the disk now.
    slowSyncAt = performance.now();
    quiet = false;
  }
  wasDue = due;
  if (version !== syncedVersion || (due && !quiet)) {
    syncWal(due);
    syncedVersion = version;
  }
  if (!due || !(quiet || holds(workerData.checkpointOnBusyDiskAfterPages))) return;
  const result = connection.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
  // Busy means another connection is checkpointing. It then answers -1 for both counts.
  if (!result.busy && result.checkpointed === result.log) {
    checkpointedVersion = version;
    pendingSince = undefined;
    wasDue = false;
  }
}

try {
  connection = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(workerData.path, {
    timeout: workerData.busyTimeoutMs,
  });
  let pragmasApplied = false;
  let consecutiveFailures = 0;
  let degraded = false;
  let waitMs = workerData.intervalMs;
  while (Atomics.wait(state, 0, ${RUNNING}, waitMs) === "timed-out") {
    try {
      if (!pragmasApplied) {
        connection.exec(workerData.pragmas);
        const pageSize = connection.prepare("PRAGMA page_size").get().page_size;
        frameSize = 24 + pageSize;
        wal = fs.openSync(workerData.path + "-wal", "r+");
        pragmasApplied = true;
      }
      keepOnDisk();
      if (consecutiveFailures > 0) {
        const previousFailures = consecutiveFailures;
        const wasDegraded = degraded;
        consecutiveFailures = 0;
        degraded = false;
        waitMs = workerData.intervalMs;
        parentPort.postMessage({
          kind: "recovered",
          previousFailures,
          wasDegraded,
        });
      } else {
        waitMs = workerData.intervalMs;
      }
    } catch (error) {
      consecutiveFailures += 1;
      waitMs = Math.min(
        workerData.maxBackoffMs,
        workerData.intervalMs * 2 ** Math.min(consecutiveFailures, 20),
      );
      const enteredDegraded = !degraded && consecutiveFailures >= workerData.degradedThreshold;
      if (enteredDegraded) {
        degraded = true;
      }
      parentPort.postMessage({
        kind: "failed",
        error: String(error && error.message ? error.message : error),
        consecutiveFailures,
        nextRetryMs: waitMs,
        degraded,
        enteredDegraded,
      });
    }
  }
} catch (error) {
  parentPort.postMessage({
    kind: "fatal",
    error: String(error && error.message ? error.message : error),
  });
} finally {
  try { wal !== undefined && fs.closeSync(wal); } catch {}
  try { connection && connection.close(); } catch {}
  Atomics.store(state, 1, ${STOPPED});
  Atomics.notify(state, 1);
}
`;

export interface WalCheckpointerInput {
  path: string;
  logger: Logger;
  onExit: () => void;
  /** How often new commits are synced, which is what a power cut can take. */
  intervalMs?: number;
  /** A checkpoint is due when commits have waited this long, or the WAL has this many pages. */
  checkpointAfterMs?: number;
  checkpointAfterPages?: number;
  /**
   * A due checkpoint waits until for `quietMs` since it fell due no sync took longer than `quickSyncMs`, or until the
   * WAL has this many pages.
   */
  quickSyncMs?: number;
  quietMs?: number;
  checkpointOnBusyDiskAfterPages?: number;
  maxBackoffMs?: number;
  degradedThreshold?: number;
  busyTimeoutMs?: number;
}

/**
 * Syncs the WAL and copies its committed pages into the database file from a worker thread. A
 * checkpoint syncs the file to disk, which takes up to a hundred milliseconds; on the daemon thread
 * it would stall the event loop on whichever write crossed SQLite's auto-checkpoint threshold. A
 * passive checkpoint takes no lock a writer needs, so it runs alongside the daemon's writes.
 *
 * The first write after a finished checkpoint restarts the WAL, and SQLite syncs the new header on
 * the writer's thread, which waits as long as the disk is busy. Without that sync a power cut could
 * mix old and new frames. So checkpoints are rare and wait until the disk is quiet, and the worker
 * syncs the WAL in between. While the worker fails and backs off, `DaemonDatabase`'s
 * `OFF_THREAD_AUTOCHECKPOINT_BACKSTOP_PAGES` bounds WAL growth without handing checkpoints
 * permanently back to the daemon thread.
 */
export class WalCheckpointer {
  private readonly state = new Int32Array(new SharedArrayBuffer(8));
  private readonly worker: Worker;
  private stopped = false;

  /** `onExit` runs when the worker ends before `stop`, so checkpoints have stopped. */
  constructor(input: WalCheckpointerInput) {
    const { logger } = input;
    const intervalMs = input.intervalMs ?? SYNC_INTERVAL_MS;
    const maxBackoffMs = Math.max(intervalMs, input.maxBackoffMs ?? MAX_BACKOFF_MS);
    const degradedThreshold = Math.max(1, input.degradedThreshold ?? DEGRADED_FAILURE_THRESHOLD);
    this.worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {
        path: input.path,
        state: this.state.buffer,
        intervalMs,
        checkpointAfterMs: input.checkpointAfterMs ?? CHECKPOINT_AFTER_MS,
        checkpointAfterPages: input.checkpointAfterPages ?? CHECKPOINT_AFTER_PAGES,
        quickSyncMs: input.quickSyncMs ?? QUICK_SYNC_MS,
        quietMs: input.quietMs ?? QUIET_MS,
        checkpointOnBusyDiskAfterPages:
          input.checkpointOnBusyDiskAfterPages ?? CHECKPOINT_ON_BUSY_DISK_AFTER_PAGES,
        maxBackoffMs,
        degradedThreshold,
        busyTimeoutMs: input.busyTimeoutMs ?? BUSY_TIMEOUT_MS,
        pragmas: CHECKPOINTER_PRAGMAS,
      },
      // Node 22 prints an experimental warning when the worker loads node:sqlite; the daemon
      // already printed it once.
      stderr: true,
    });
    this.worker.stderr.resume();
    this.worker.on("message", (message: WorkerMessage) => {
      if (message.kind === "recovered") {
        logger.info(
          {
            previousFailures: message.previousFailures,
            wasDegraded: message.wasDegraded,
            degraded: false,
          },
          "Database WAL checkpointer recovered",
        );
        return;
      }
      if (message.kind === "fatal") {
        logger.warn({ error: message.error }, "Database WAL checkpoint failed");
        return;
      }
      const logFields = {
        error: message.error,
        consecutiveFailures: message.consecutiveFailures,
        nextRetryMs: message.nextRetryMs,
        degraded: message.degraded,
      };
      if (message.enteredDegraded) {
        logger.warn(logFields, "Database WAL checkpointer degraded; continuing with backoff");
      }
      if (!message.degraded || message.enteredDegraded) {
        logger.warn(logFields, "Database WAL checkpoint failed");
      } else {
        logger.info(logFields, "Database WAL checkpoint failed");
      }
    });
    this.worker.on("error", (error) => {
      logger.warn({ err: error }, "Database WAL checkpointer failed");
    });
    this.worker.on("exit", () => {
      if (!this.stopped) input.onExit();
    });
    this.worker.unref();
  }

  /**
   * Stops the worker, blocking until it has closed its connection, for at most two seconds. False
   * when it had not closed by then; it is terminated either way.
   */
  stop(): boolean {
    if (this.stopped) return true;
    this.stopped = true;
    Atomics.store(this.state, 0, STOPPING);
    Atomics.notify(this.state, 0);
    const closed = Atomics.wait(this.state, 1, 0, STOP_TIMEOUT_MS) !== "timed-out";
    void this.worker.terminate();
    return closed;
  }
}
