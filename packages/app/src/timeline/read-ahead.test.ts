import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Agent } from "@/stores/session-store";
import {
  createTimelineReadAhead,
  READ_AHEAD_CHARS_PER_HOUR,
  READ_AHEAD_READS_PER_HOUR,
  selectReadAheadChats,
  type TimelineReadAheadSource,
} from "./read-ahead";

const NOW = Date.parse("2026-12-26T10:00:00.000Z");
const HOUR_MS = 60 * 60_000;
const OPEN_TURN: Agent["turn"] = {
  phase: "open",
  turnId: "turn-1",
  startedAt: null,
  cancellationRequestId: null,
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

function agent(id: string, hoursAgo: number, fields: Partial<Agent> = {}): Agent {
  const lastActivityAt = new Date(NOW - hoursAgo * HOUR_MS);
  const turn = { phase: "idle" };
  return { id, lastActivityAt, parentAgentId: null, turn, ...fields } as Agent;
}

/** A host that answers each read when the test says so. `news` says when a chat got news. */
function host(
  candidates: string[],
  options: { quiet?: () => boolean; news?: Record<string, number> } = {},
) {
  const reads: string[] = [];
  const answers: ((chars: number) => void)[] = [];
  const source: TimelineReadAheadSource = {
    serverId: `server-${candidates.join()}`,
    candidates: () =>
      candidates.map((agentId) => ({ agentId, newsAt: options.news?.[agentId] ?? 0 })),
    isQuiet: options.quiet ?? (() => true),
    read: (agentId) => {
      reads.push(agentId);
      return new Promise((resolve) => answers.push(resolve));
    },
  };
  const answer = async (chars = 1_000, pause = 5_000) => {
    answers.shift()?.(chars);
    await vi.advanceTimersByTimeAsync(pause);
  };
  return { source, reads, answer };
}

const readAhead = () => createTimelineReadAhead({ whenIdle: (callback) => callback() });

it("puts the latest news first and leaves out the chats he would not tap", () => {
  const agents = [
    agent("yesterday", 30),
    agent("this-morning", 2, { lastUserMessageAt: new Date(NOW - 2 * HOUR_MS) }),
    agent("just-now", 0),
    agent("finished-long-ago", 40, { requiresAttention: true }),
    agent("asks", 1, { requiresAttention: true, attentionTimestamp: new Date(NOW - HOUR_MS) }),
    agent("archived", 0, { archivedAt: new Date(NOW) }),
    agent("background", 0, { background: true }),
    agent("subagent", 0, { parentAgentId: "just-now" }),
    agent("works", 0, { turn: OPEN_TURN, requiresAttention: true, attentionReason: "finished" }),
    agent("works-until-he-says-yes", 3, {
      turn: OPEN_TURN,
      requiresAttention: true,
      attentionReason: "permission",
      attentionTimestamp: new Date(NOW - 3 * HOUR_MS),
    }),
  ];

  expect(selectReadAheadChats(agents, NOW)).toEqual([
    { agentId: "just-now", newsAt: 0 },
    { agentId: "asks", newsAt: NOW - HOUR_MS },
    { agentId: "this-morning", newsAt: NOW - 2 * HOUR_MS },
    { agentId: "works-until-he-says-yes", newsAt: NOW - 3 * HOUR_MS },
    { agentId: "finished-long-ago", newsAt: 0 },
  ]);
});

it("reads one chat at a time and each once", async () => {
  const { source, reads, answer } = host(["a", "b"]);
  readAhead().start(source);

  await vi.advanceTimersByTimeAsync(5_000);
  expect(reads).toEqual(["a"]);
  await answer();
  expect(reads).toEqual(["a", "b"]);
  await answer();
  expect(reads).toEqual(["a", "b"]);
});

it("reads a chat again for each news", async () => {
  const news: Record<string, number> = { a: NOW };
  const { source, reads, answer } = host(["a"], { news });
  const reader = readAhead();
  const first = reader.start(source);
  await vi.advanceTimersByTimeAsync(5_000);
  await answer();
  expect(reads).toEqual(["a"]);

  // The app left the screen and came back.
  first.stop();
  const second = reader.start(source);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(reads).toEqual(["a"]);

  news.a = NOW + 1;
  second.wake();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(reads).toEqual(["a", "a"]);
});

it("reads one chat at a time over two hosts", async () => {
  const reader = readAhead();
  const first = host(["a"]);
  const second = host(["b"]);
  reader.start(first.source);
  reader.start(second.source);

  await vi.advanceTimersByTimeAsync(5_000);
  expect(first.reads).toEqual(["a"]);
  expect(second.reads).toEqual([]);
  await first.answer();
  expect(second.reads).toEqual(["b"]);
});

it("waits while a chat loads", async () => {
  let isQuiet = false;
  const { source, reads } = host(["a"], { quiet: () => isQuiet });
  readAhead().start(source);

  await vi.advanceTimersByTimeAsync(10_000);
  expect(reads).toEqual([]);
  isQuiet = true;
  await vi.advanceTimersByTimeAsync(2_000);
  expect(reads).toEqual(["a"]);
});

it("reads a chat that joins the list, and nothing after the host went away", async () => {
  const candidates: string[] = [];
  const { source, reads, answer } = host(candidates);
  const reader = readAhead().start(source);
  await vi.advanceTimersByTimeAsync(5_000);

  candidates.push("new");
  reader.wake();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(reads).toEqual(["new"]);

  candidates.push("later");
  reader.stop();
  await answer();
  reader.wake();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(reads).toEqual(["new"]);
});

it("keeps its pause after a slow read, however often the list changed meanwhile", async () => {
  const { source, reads, answer } = host(["slow", "b", "c"]);
  const reader = readAhead().start(source);
  await vi.advanceTimersByTimeAsync(1_000);
  for (let time = 0; time < 10; time += 1) {
    reader.wake();
    await vi.advanceTimersByTimeAsync(1_000);
  }
  source.read = async (agentId) => {
    reads.push(agentId);
    return 1;
  };

  await answer(1_000, 100);
  expect(reads).toEqual(["slow"]);
  await vi.advanceTimersByTimeAsync(200);
  expect(reads).toEqual(["slow", "b"]);
  await vi.advanceTimersByTimeAsync(200);
  expect(reads).toEqual(["slow", "b", "c"]);
});

it("tries a chat that cannot be read once, however often the app comes back", async () => {
  const { source, reads } = host(["broken"]);
  source.read = async (agentId) => {
    reads.push(agentId);
    throw new Error("No stored history");
  };
  const reader = readAhead();
  for (let time = 0; time < 10; time += 1) {
    const run = reader.start(source);
    await vi.advanceTimersByTimeAsync(5_000);
    run.stop();
  }
  expect(reads).toEqual(["broken"]);
});

it("reads a chat again when the app stopped during its read", async () => {
  const { source, reads } = host(["a"]);
  const answers: (() => void)[] = [];
  source.read = (agentId) => {
    reads.push(agentId);
    return new Promise((_, reject) => answers.push(() => reject(new Error("disconnected"))));
  };
  const reader = readAhead();
  for (const linkGoesFirst of [true, false]) {
    const run = reader.start(source);
    await vi.advanceTimersByTimeAsync(5_000);
    if (linkGoesFirst) answers.shift()?.();
    await vi.advanceTimersByTimeAsync(10);
    run.stop();
    answers.shift()?.();
    await vi.advanceTimersByTimeAsync(5_000);
  }
  expect(reads).toEqual(["a", "a"]);
  reader.start(source);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(reads).toEqual(["a", "a", "a"]);
});

it("goes on with the next chat when one cannot be read", async () => {
  const { source, reads } = host(["broken", "b"]);
  const read = source.read;
  source.read = (agentId) => {
    void read(agentId);
    return agentId === "broken" ? Promise.reject(new Error("offline")) : Promise.resolve(1);
  };
  readAhead().start(source);

  await vi.advanceTimersByTimeAsync(5_000);
  expect(reads).toEqual(["broken", "b"]);
});

it("stops at the reads of one hour and goes on in the next", async () => {
  const ids = Array.from({ length: READ_AHEAD_READS_PER_HOUR + 1 }, (_, index) => `chat-${index}`);
  const { source, reads } = host(ids);
  const read = source.read;
  source.read = async (agentId) => {
    void read(agentId);
    return 1;
  };
  readAhead().start(source);

  await vi.advanceTimersByTimeAsync(HOUR_MS / 2);
  expect(reads).toHaveLength(READ_AHEAD_READS_PER_HOUR);
  await vi.advanceTimersByTimeAsync(HOUR_MS);
  expect(reads).toEqual(ids);
});

it("stops when one hour's data is used", async () => {
  const { source, reads, answer } = host(["big", "b"]);
  readAhead().start(source);

  await vi.advanceTimersByTimeAsync(5_000);
  await answer(READ_AHEAD_CHARS_PER_HOUR);
  expect(reads).toEqual(["big"]);
  await vi.advanceTimersByTimeAsync(HOUR_MS);
  expect(reads).toEqual(["big", "b"]);
});
