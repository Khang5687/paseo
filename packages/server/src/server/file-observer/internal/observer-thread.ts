import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { noteWork } from "../../stop-recorder.js";
import { threadEntry } from "../../thread-entry.js";
import type {
  FileChange,
  FileObserver,
  FileObserverCallback,
  FileObserverDiagnostics,
  FileObserverOptions,
  FileObserverSubscription,
} from "../index.js";
import { emptyDiagnostics } from "./service.js";

const WORKER = threadEntry(import.meta.url, "observer-worker");

/** The thread ends after this long without a watch, which gives its memory back. */
const IDLE_MS = 60_000;

/** The thread is asked for a sign of life this often; two without an answer, and it counts as hung. */
const SILENCE_MS = 10_000;

/** Closing waits no longer for the thread: one that is stuck in a call to the disk does not end. */
const CLOSE_MS = 2_000;

/** A walk makes many short-lived objects; a small nursery keeps the thread's memory low. */
const RESOURCE_LIMITS = { maxYoungGenerationSizeMb: 4 };

export type ObserverRequest =
  | {
      type: "subscribe";
      watch: number;
      directory: string;
      options: Omit<FileObserverOptions, "signal">;
    }
  | { type: "updateIgnore"; watch: number; paths: string[] }
  | { type: "unsubscribe"; watch: number };

export type ToObserverThread =
  | { type: "call"; id: number; request: ObserverRequest }
  | { type: "abort"; watch: number }
  | { type: "diagnostics" };

/** A structured clone keeps an error's message and stack, but not its `code`. */
export interface WireError {
  error: Error;
  properties: Record<string, unknown>;
}

export type FromObserverThread = { diagnostics: FileObserverDiagnostics } & (
  | { type: "answer"; id: number; error?: WireError }
  | { type: "events"; watch: number; events: FileChange[] }
  | { type: "failed"; watch: number; error: WireError }
  | { type: "diagnostics" }
);

interface Waiting {
  resolve(): void;
  reject(error: unknown): void;
}

export interface FileObserverThreadOptions {
  onLost?: (error: Error) => void;
  silenceMs?: number;
}

/**
 * A file observer that lives on a thread of its own. Watching a checkout stats, reads and watches
 * each of its directories, which on the daemon's thread is most of the work of an app that opens.
 *
 * Messages arrive in the order they were sent, so the barriers of `FileObserverSubscription` hold:
 * whatever the thread delivered before an answer has reached its callback before the answer does.
 */
export class FileObserverThread implements FileObserver {
  private worker: Worker | null = null;
  private readonly waiting = new Map<number, Waiting>();
  private readonly callbacks = new Map<number, FileObserverCallback>();
  private lastId = 0;
  private idle: NodeJS.Timeout | undefined;
  /** The idle thread's end, which `close` waits for too. */
  private ending: Promise<unknown> | undefined;
  private closing: Promise<void> | null = null;
  private diagnostics = emptyDiagnostics();
  private signsOfLife: NodeJS.Timeout | undefined;
  private unanswered = 0;

  constructor(private readonly options: FileObserverThreadOptions = {}) {}

  async subscribe(
    directory: string,
    callback: FileObserverCallback,
    { signal, ...options }: FileObserverOptions = {},
  ): Promise<FileObserverSubscription> {
    if (this.closing) throw new Error("File observer is closed");
    signal?.throwIfAborted();
    const watch = ++this.lastId;
    const abort = () => {
      this.callbacks.delete(watch);
      this.post({ type: "abort", watch });
    };
    this.callbacks.set(watch, callback);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      await this.call({ type: "subscribe", watch, directory, options });
      if (signal?.aborted) await this.call({ type: "unsubscribe", watch });
      signal?.throwIfAborted();
    } catch (error) {
      this.callbacks.delete(watch);
      this.rest();
      throw signal?.aborted ? signal.reason : error;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
    return {
      // A watch that failed or was released has nothing left to change.
      updateIgnore: async (paths) => {
        if (this.callbacks.has(watch)) await this.call({ type: "updateIgnore", watch, paths });
      },
      unsubscribe: async () => {
        this.callbacks.delete(watch);
        const { worker } = this;
        if (this.closing) await this.closing;
        else if (worker) {
          await this.call({ type: "unsubscribe", watch }).catch((error) => {
            // A thread that is gone took the watch with it.
            if (this.worker === worker) throw error;
          });
        }
      },
    };
  }

  /** As of the thread's last message. Every read asks for a new one, for the read after it. */
  getDiagnostics(): FileObserverDiagnostics {
    this.post({ type: "diagnostics" });
    return this.closing ? emptyDiagnostics() : { ...this.diagnostics };
  }

  close(): Promise<void> {
    this.closing ??= this.end();
    return this.closing;
  }

  private async end(): Promise<void> {
    clearTimeout(this.idle);
    this.callbacks.clear();
    const { worker } = this;
    if (!worker) {
      await this.ending;
      return;
    }
    // The end of the thread closes its watches.
    await Promise.race([
      this.lose(worker, new Error("File observer is closed")),
      sleep(CLOSE_MS, undefined, { ref: false }),
    ]);
  }

  private call(request: ObserverRequest): Promise<void> {
    clearTimeout(this.idle);
    this.worker ??= this.start();
    this.worker.ref();
    const id = ++this.lastId;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.post({ type: "call", id, request });
    });
  }

  /** A walk may take long, but the thread answers between its steps. */
  private askForLife(worker: Worker): void {
    // Two, because after a sleep of the machine this timer can run before the messages that wait.
    if (this.unanswered >= 2) {
      void this.lose(worker, new Error("The file observer's thread does not answer"));
      return;
    }
    this.unanswered += 1;
    this.post({ type: "diagnostics" });
  }

  private post(message: ToObserverThread): void {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- not a window
    this.worker?.postMessage(message);
  }

  private start(): Worker {
    const worker = new Worker(WORKER.url, {
      execArgv: WORKER.execArgv,
      resourceLimits: RESOURCE_LIMITS,
    });
    worker.on("error", (error: Error) => void this.lose(worker, error));
    worker.on("exit", () => {
      void this.lose(worker, new Error("The file observer's thread ended"));
    });
    worker.on("message", (message: FromObserverThread) => {
      if (this.worker === worker) this.receive(message);
    });
    this.unanswered = 0;
    this.signsOfLife = setInterval(
      () => this.askForLife(worker),
      this.options.silenceMs ?? SILENCE_MS,
    );
    this.signsOfLife.unref();
    return worker;
  }

  private forget(): void {
    clearInterval(this.signsOfLife);
    this.worker = null;
    this.diagnostics = emptyDiagnostics();
  }

  /** Whoever watches gets the error, as from any watch that fails, and can watch again. */
  private async lose(worker: Worker, error: Error): Promise<void> {
    if (this.worker !== worker) return;
    this.forget();
    const callbacks = [...this.callbacks.values()];
    this.callbacks.clear();
    const waiting = [...this.waiting.values()];
    this.waiting.clear();
    if (!this.closing) this.options.onLost?.(error);
    for (const { reject } of waiting) reject(error);
    for (const callback of callbacks) callback(error, []);
    await worker.terminate();
  }

  private receive(message: FromObserverThread): void {
    this.unanswered = 0;
    this.diagnostics = message.diagnostics;
    if (message.type === "diagnostics") return;
    if (message.type === "events") {
      const startedAt = performance.now();
      this.callbacks.get(message.watch)?.(null, message.events);
      noteWork("fileChanges", startedAt, "checkout");
      return;
    }
    if (message.type === "failed") {
      const callback = this.callbacks.get(message.watch);
      this.callbacks.delete(message.watch);
      callback?.(fromWire(message.error), []);
      this.rest();
      return;
    }
    const waiting = this.waiting.get(message.id);
    this.waiting.delete(message.id);
    if (message.error) waiting?.reject(fromWire(message.error));
    else waiting?.resolve();
    this.rest();
  }

  /** Without a watch the thread holds no process open, and ends after a while. */
  private rest(): void {
    const { worker } = this;
    if (!worker || this.closing || this.waiting.size > 0 || this.callbacks.size > 0) return;
    worker.unref();
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      this.forget();
      this.ending = worker.terminate();
    }, IDLE_MS);
    this.idle.unref();
  }
}

export function toWire(error: Error): WireError {
  return { error, properties: { ...error } };
}

function fromWire({ error, properties }: WireError): Error {
  return Object.assign(error, properties);
}
