import { once } from "node:events";
import { stat } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import type { AgentStreamEvent, AgentTimelineItem } from "../../agent-sdk-types.js";
import { threadEntry } from "../../../thread-entry.js";
import { streamOmpHistory, type OmpHistoryReplay, type OmpHistoryStreamInput } from "./history.js";
import type { OmpHistoryBatch } from "./history-worker.js";

// Below this the whole read costs less than starting a thread.
const THREAD_MIN_BYTES = 4 * 1024 * 1024;

const WORKER = threadEntry(import.meta.url, "history-worker");

async function sizeOf(file: string): Promise<number> {
  // The read itself decides what a missing file means.
  return (await stat(file).catch(() => null))?.size ?? 0;
}

/**
 * The session's history. A long chat is hundreds of MB, and one record of it can be 20 MB that
 * only a single `JSON.parse` call can read, so its file is read and mapped on a thread of its own.
 */
async function* readOmpHistory(
  input: OmpHistoryStreamInput,
): AsyncGenerator<AgentStreamEvent, OmpHistoryReplay> {
  if (!input.sessionFile || (await sizeOf(input.sessionFile)) < THREAD_MIN_BYTES) {
    return yield* streamOmpHistory(input);
  }
  const worker = new Worker(WORKER.url, { workerData: input, execArgv: WORKER.execArgv });
  const { promise: ended, reject } = Promise.withResolvers<never>();
  worker.once("error", reject);
  worker.once("exit", (code) => reject(new Error(`OMP history worker exited with ${code}`)));
  // It also ends after the last batch, when nothing waits for it.
  ended.catch(() => {});
  try {
    for (;;) {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- not a window
      worker.postMessage("next");
      const [batch] = (await Promise.race([once(worker, "message"), ended])) as [OmpHistoryBatch];
      yield* batch.events;
      if (batch.replay) return batch.replay;
    }
  } finally {
    await worker.terminate();
  }
}

/**
 * Replays the session, then the current todo snapshot. The snapshot has no session entry of
 * its own, so it takes the last replayed timestamp: unstamped, the daemon records it at
 * hydration time, and the last turn's footer then reads "now" and a duration spanning every
 * day since the turn really ended.
 */
export async function* streamOmpHistoryWithTodos(
  input: OmpHistoryStreamInput & {
    readTodos: (replay: OmpHistoryReplay) => readonly AgentTimelineItem[];
  },
): AsyncGenerator<AgentStreamEvent, OmpHistoryReplay> {
  const { readTodos, ...history } = input;
  const replay = yield* readOmpHistory(history);
  for (const item of readTodos(replay)) {
    yield {
      type: "timeline",
      provider: input.provider,
      item,
      ...(replay.lastTimelineTimestamp ? { timestamp: replay.lastTimelineTimestamp } : {}),
    };
  }
  return replay;
}
