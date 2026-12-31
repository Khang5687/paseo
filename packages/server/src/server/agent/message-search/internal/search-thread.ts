import { Worker } from "node:worker_threads";
import { sourceWorkerExecArgv } from "../../../../utils/source-worker.js";
import type { MessageSearchQueries } from "./store.js";

const FROM_SOURCE = import.meta.url.endsWith(".ts");
const ENTRY = new URL(FROM_SOURCE ? "./search-worker.ts" : "./search-worker.js", import.meta.url);

/** The thread ends after this long without a search, which gives its memory back. */
const IDLE_MS = 60_000;

export interface SearchCall {
  id: number;
  method: keyof MessageSearchQueries;
  args: unknown[];
}

export type SearchAnswer = { id: number; value: unknown } | { id: number; error: unknown };

interface Waiting {
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

/**
 * Runs `MessageSearchQueries` on a thread with its own read-only connection, one query at a time.
 * A query reads the whole index, and waits for the disk when it is not in memory; on the daemon's
 * thread that would stop every chat. The thread starts with a search, and anew after it failed.
 */
export class SearchThread {
  private worker: Worker | null = null;
  private readonly waiting = new Map<number, Waiting>();
  private lastId = 0;
  private idle: ReturnType<typeof setTimeout> | undefined;
  /** The idle thread's end, which `close` waits for too. */
  private ending: Promise<unknown> | undefined;

  constructor(private readonly path: string) {}

  run<M extends keyof MessageSearchQueries>(
    method: M,
    ...args: Parameters<MessageSearchQueries[M]>
  ): Promise<ReturnType<MessageSearchQueries[M]>> {
    clearTimeout(this.idle);
    const worker = (this.worker ??= this.start());
    const call: SearchCall = { id: ++this.lastId, method, args };
    return new Promise((resolve, reject) => {
      this.waiting.set(call.id, { resolve: resolve as Waiting["resolve"], reject });
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- not a window
      worker.postMessage(call);
    });
  }

  /** Ends the thread and its connection, after the query it is in. Waiting searches fail. */
  async close(): Promise<void> {
    clearTimeout(this.idle);
    await (this.worker?.terminate() ?? this.ending);
  }

  private start(): Worker {
    const worker = new Worker(ENTRY, {
      workerData: this.path,
      execArgv: FROM_SOURCE ? sourceWorkerExecArgv() : [],
      // Node 22 prints an experimental warning when the worker loads node:sqlite; the daemon
      // already printed it once.
      stderr: true,
    });
    worker.stderr.resume();
    const ended = (error: unknown) => {
      if (this.worker !== worker) return;
      this.worker = null;
      for (const { reject } of this.waiting.values()) reject(error);
      this.waiting.clear();
    };
    worker.on("error", ended);
    worker.on("exit", () => ended(new Error("Search is not available on this host")));
    worker.on("message", (answer: SearchAnswer) => {
      const waiting = this.waiting.get(answer.id);
      // The thread's error can arrive before an answer it sent earlier.
      if (!waiting) return;
      this.waiting.delete(answer.id);
      if ("error" in answer) waiting.reject(answer.error);
      else waiting.resolve(answer.value);
      if (this.waiting.size === 0) this.endWhenIdle(worker);
    });
    // Last, because a "message" listener makes the thread hold the process again.
    worker.unref();
    return worker;
  }

  private endWhenIdle(worker: Worker): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      this.worker = null;
      this.ending = worker.terminate();
    }, IDLE_MS);
    this.idle.unref();
  }
}
