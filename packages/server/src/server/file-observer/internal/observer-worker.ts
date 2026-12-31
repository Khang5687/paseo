// Runs on the file observer's thread; see observer-thread.ts.
import { parentPort } from "node:worker_threads";
import { createFileObserver, type FileObserverSubscription } from "../index.js";
import {
  toWire,
  type FromObserverThread,
  type ObserverRequest,
  type ToObserverThread,
} from "./observer-thread.js";
import { toError } from "./paths.js";

type Message = FromObserverThread extends infer One
  ? One extends unknown
    ? Omit<One, "diagnostics">
    : never
  : never;

const observer = createFileObserver();
const starting = new Map<number, AbortController>();
const watches = new Map<number, FileObserverSubscription>();

function post(message: Message): void {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- not a window
  parentPort!.postMessage({ ...message, diagnostics: observer.getDiagnostics() });
}

async function run(request: ObserverRequest): Promise<void> {
  const { watch } = request;
  if (request.type === "updateIgnore") return watches.get(watch)?.updateIgnore(request.paths);
  if (request.type === "unsubscribe") {
    await watches.get(watch)?.unsubscribe();
    watches.delete(watch);
    return;
  }
  const controller = new AbortController();
  starting.set(watch, controller);
  try {
    const subscription = await observer.subscribe(
      request.directory,
      (error, events) => {
        if (error) post({ type: "failed", watch, error: toWire(error) });
        else post({ type: "events", watch, events });
      },
      { ...request.options, signal: controller.signal },
    );
    watches.set(watch, subscription);
  } finally {
    starting.delete(watch);
  }
}

parentPort!.on("message", async (message: ToObserverThread) => {
  if (message.type === "abort") {
    starting.get(message.watch)?.abort();
    return;
  }
  if (message.type === "diagnostics") {
    post(message);
    return;
  }
  const { id, request } = message;
  try {
    await run(request);
    post({ type: "answer", id });
  } catch (error) {
    post({ type: "answer", id, error: toWire(toError(error)) });
  }
});
