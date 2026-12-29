import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  record,
  type ValueOf,
} from "fast-check";
import { expect, test } from "vitest";
import { stopTerminals } from "./terminal-shutdown.js";

const move = record({
  terminal: constantFrom("terminal-1", "terminal-2", "terminal-3"),
  to: constantFrom("chat-1", "chat-2", "chat-3"),
});

/** A terminal worker as the daemon sees it: it answers in turn, and drops the rest on a detach. */
function createWorker(moves: ValueOf<typeof move>[]) {
  const owners = new Map<string, string>();
  const waiting = [...moves];
  let running = true;
  return {
    owners,
    isRunning: () => running,
    async detach(options?: { afterPendingRequests?: boolean }) {
      if (!options?.afterPendingRequests) waiting.length = 0;
      while (waiting.length > 0) {
        await Promise.resolve();
        const { terminal, to } = waiting.shift()!;
        owners.set(terminal, to);
      }
    },
    async closeTerminals() {
      running = false;
    },
  };
}

test("rule: a terminal I moved to another chat is still there after the host restarts", async () => {
  await assertProperty(
    asyncProperty(array(move, { maxLength: 8 }), async (moves) => {
      const worker = createWorker(moves);
      await stopTerminals(worker, { keepTerminals: true });

      expect(worker.isRunning()).toBe(true);
      expect(worker.owners).toEqual(new Map(moves.map(({ terminal, to }) => [terminal, to])));
    }),
  );
});

test("a stop that does not keep the terminals closes them", async () => {
  const worker = createWorker([]);
  await stopTerminals(worker, { keepTerminals: false });
  expect(worker.isRunning()).toBe(false);
});
