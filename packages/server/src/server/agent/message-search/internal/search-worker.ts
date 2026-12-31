// Runs on the search thread; see search-thread.ts.
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import type { SearchAnswer, SearchCall } from "./search-thread.js";
import { MessageSearchQueries } from "./store.js";

const BUSY_TIMEOUT_MS = 5000;

const connection = new DatabaseSync(workerData as string, {
  readOnly: true,
  timeout: BUSY_TIMEOUT_MS,
});
connection.exec("PRAGMA temp_store = MEMORY");
const queries = new MessageSearchQueries({
  get: <T>(sql: string, ...params: (string | number)[]) =>
    connection.prepare(sql).get(...params) as T | undefined,
  all: <T>(sql: string, ...params: (string | number)[]) =>
    connection.prepare(sql).all(...params) as T[],
});

function answer({ id, method, args }: SearchCall): SearchAnswer {
  try {
    const run = queries[method] as (...input: unknown[]) => unknown;
    return { id, value: run.apply(queries, args) };
  } catch (error) {
    return { id, error };
  }
}

parentPort!.on("message", (call: SearchCall) => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- not a window
  parentPort!.postMessage(answer(call));
});
