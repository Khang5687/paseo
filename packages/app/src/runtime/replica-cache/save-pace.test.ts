import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CachedTimeline } from ".";
import { createTestDevice } from "./device.test-fixture";

const SERVER_ID = "cached-host";
const AGENT_ID = "agent-1";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function reply(text: string, turn: "open" | "ended"): CachedTimeline {
  const timestamp = new Date("2026-08-26T10:00:00.000Z");
  return {
    agentId: AGENT_ID,
    items: [{ id: "reply", kind: "assistant_message", text, timestamp }],
    range: { epoch: "epoch-1", startSeq: 1, endSeq: 12 },
    hasOlder: false,
    ...(turn === "open" ? { unsettledTurn: { turnId: "turn-1", startedAt: timestamp } } : {}),
  };
}

function openDevice() {
  const device = createTestDevice(SERVER_ID);
  const cache = device.launch();
  return {
    cache,
    commit: (timeline: CachedTimeline) => cache.commitTimeline(SERVER_ID, AGENT_ID, timeline),
    /** What the next cold start would show. */
    async savedText(): Promise<string | undefined> {
      const [item] = (await device.launch().readTimeline(SERVER_ID, AGENT_ID))?.items ?? [];
      return item?.kind === "assistant_message" ? item.text : undefined;
    },
  };
}

it("saves a chat every five seconds while its turn is open", async () => {
  const { commit, savedText } = openDevice();
  const saved: (string | undefined)[] = [];
  for (let second = 1; second <= 10; second += 1) {
    commit(reply(`text ${second}`, "open"));
    await vi.advanceTimersByTimeAsync(1_000);
    saved.push(await savedText());
  }
  expect(saved.slice(0, 4)).toEqual([undefined, undefined, undefined, undefined]);
  expect(new Set(saved.slice(4, 9))).toEqual(new Set(["text 5"]));
  expect(saved[9]).toBe("text 10");
});

it("saves a chat a second after its turn ends", async () => {
  const { commit, savedText } = openDevice();
  commit(reply("half", "open"));
  await vi.advanceTimersByTimeAsync(500);
  commit(reply("whole", "ended"));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await savedText()).toBe("whole");
});

it("saves a chat with an open turn at once when the app is left", async () => {
  const { cache, commit, savedText } = openDevice();
  commit(reply("half", "open"));
  await cache.flush();
  expect(await savedText()).toBe("half");
});
