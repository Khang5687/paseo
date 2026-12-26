import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LookAhead, type ShowPage } from "./look-ahead";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

/** Pages that arrive when the test says so. */
function createPages() {
  const reads: number[] = [];
  const answers = new Map<number, { resolve(page: ShowPage): void; reject(error: Error): void }>();
  const lookAhead = new LookAhead((_epoch, seq) => {
    reads.push(seq);
    return new Promise((resolve, reject) => answers.set(seq, { resolve, reject }));
  });
  return {
    lookAhead,
    reads,
    async arrive(seq: number) {
      answers.get(seq)!.resolve(async () => seq);
      await vi.advanceTimersByTimeAsync(0);
    },
    async fail(seq: number) {
      answers.get(seq)!.reject(new Error("Host disconnected"));
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

it("keeps only the pages of the matches around the reader", async () => {
  const { lookAhead, reads, arrive } = createPages();
  void lookAhead.keep("epoch", [1, 9]);
  await arrive(1);
  // The reader moved on while page 9 was being read.
  void lookAhead.keep("epoch", [4]);
  await arrive(9);
  await arrive(4);
  expect(reads).toEqual([1, 9, 4]);
  expect(lookAhead.take(1)).toBeUndefined();
  expect(lookAhead.take(9)).toBeUndefined();
  await expect(lookAhead.take(4)!()).resolves.toBe(4);
});

it("lets go of pages from another epoch, also of one still being read", async () => {
  const { lookAhead, reads, arrive } = createPages();
  void lookAhead.keep("epoch", [1, 9]);
  await arrive(1);
  void lookAhead.keep("epoch-2", [1, 9]);
  await arrive(9);
  expect(lookAhead.take(1)).toBeUndefined();
  expect(lookAhead.take(9)).toBeUndefined();
  expect(reads.slice(0, 3)).toEqual([1, 9, 1]);
});

it("reads the pages in the order given, and knows the ones on their way", async () => {
  const { lookAhead, reads, arrive } = createPages();
  void lookAhead.keep("epoch", [9]);
  // The far page is asked for while the near one is still being read.
  void lookAhead.keep("epoch", [9, 1]);
  expect(reads).toEqual([9]);
  expect(lookAhead.has(1)).toBe(true);
  await arrive(9);
  expect(reads).toEqual([9, 1]);
  await arrive(1);
  expect(lookAhead.take(1)).toBeDefined();
  expect(lookAhead.has(1)).toBe(false);
  expect(lookAhead.has(9)).toBe(true);
});

it("goes on after a page that could not be read", async () => {
  const { lookAhead, reads, arrive, fail } = createPages();
  void lookAhead.keep("epoch", [1, 9]);
  await fail(1);
  await arrive(9);
  expect(lookAhead.take(9)).toBeDefined();
  void lookAhead.keep("epoch", [4]);
  await arrive(4);
  expect(reads).toEqual([1, 9, 4]);
  expect(lookAhead.take(4)).toBeDefined();
});
