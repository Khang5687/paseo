import type { AgentTimelineSearchPayload } from "@getpaseo/client/internal/daemon-client";
import { afterEach, expect, it, vi } from "vitest";
import { hydrateStreamState, type StreamItem } from "@/types/stream";
import { ChatFindModel, type ChatFindOperations } from "./model";
import type { ChatFindTerms } from "./types";

type Locations = Array<{ seq: number; role: "user" | "assistant"; count?: number }>;

function response(locations: Locations, nextCursor: number | null = null) {
  return {
    agentId: "agent",
    requestId: "request",
    epoch: "epoch",
    locations,
    nextCursor,
    error: null,
  };
}
const inReplies = (...seqs: number[]): Locations =>
  seqs.map((seq) => ({ seq, role: "assistant", count: 1 }));

function message(seq: number, text = "target"): StreamItem {
  return {
    id: `row-${seq}`,
    kind: "assistant_message",
    text,
    timestamp: new Date(0),
    timelineCursor: { epoch: "epoch", seq, anchorSeq: seq },
  };
}

let open: ChatFindModel | null = null;
afterEach(() => {
  open?.close();
  open = null;
  // Mocks first: one may stand on the fake clock.
  vi.restoreAllMocks();
  vi.useRealTimers();
});
/** A model on a host that finds nothing and shows every match it is asked for. */
function createModel(operations: Partial<ChatFindOperations>): ChatFindModel {
  open = new ChatFindModel({
    anyAccent: () => true,
    async search() {
      return response([]);
    },
    async load() {
      throw new Error("Already loaded");
    },
    async readAhead() {
      throw new Error("Nothing to read");
    },
    async reveal() {
      return { count: 1, occurrence: 0 };
    },
    clear() {},
    ...operations,
  });
  return open;
}
/** Settled: the match is on screen and the host has answered. */
async function searched(model: ChatFindModel) {
  await expect.poll(() => model.getSnapshot()).toMatchObject({ phase: "ready", complete: true });
}
const never = new Promise<never>(() => {});

it("shows the newest loaded match before the host answers, and steps between loaded ones", async () => {
  const revealed: string[] = [];
  const model = createModel({
    search: () => never,
    async reveal(id) {
      revealed.push(id);
      return { count: 1, occurrence: 0 };
    },
  });
  model.updateHistory("epoch", [message(1), message(2, "none"), message(3)], null);
  model.open();
  model.setQuery("target");
  expect(revealed).toEqual(["row-3"]);
  await expect.poll(() => model.getSnapshot().phase).toBe("ready");
  expect(model.getSnapshot()).toMatchObject({ occurrence: 0, count: 2, complete: false });
  model.next();
  await expect.poll(() => model.getSnapshot().phase).toBe("ready");
  expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-1", occurrence: 1 });
  model.previous();
  await expect.poll(() => model.getSnapshot().phase).toBe("ready");
  expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-3", occurrence: 0 });
});

/** Rows 8 and 9 are loaded, row 8 is on screen, and the host has not answered. */
async function atTheOldestLoaded(anyAccent = true) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const shown: string[] = [];
  let answer!: (value: AgentTimelineSearchPayload) => void;
  let refuse!: (error: Error) => void;
  const model = createModel({
    anyAccent: () => anyAccent,
    search: ({ text }) =>
      text
        ? new Promise((resolve, reject) => {
            answer = resolve;
            refuse = reject;
          })
        : Promise.resolve(response([])),
    async load() {
      model.updateHistory(
        "epoch",
        [2, 5, 8, 9].map((seq) => message(seq)),
        null,
      );
    },
    async reveal(id) {
      shown.push(id);
      return { count: 1, occurrence: 0 };
    },
    clear: () => void shown.push("clear"),
  });
  model.updateHistory("epoch", [message(8), message(9)], null);
  model.open();
  model.setQuery("target");
  await vi.advanceTimersByTimeAsync(300);
  model.next();
  await vi.advanceTimersByTimeAsync(0);
  expect(shown.at(-1)).toBe("row-8");
  shown.length = 0;
  return {
    model,
    shown,
    async answer(page: AgentTimelineSearchPayload) {
      answer(page);
      await vi.advanceTimersByTimeAsync(0);
    },
    async refuse() {
      refuse(new Error("Host disconnected"));
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

it.each([
  ["new", true],
  ["old", false],
])(
  "waits at the oldest loaded match for a %s host that is still reading",
  async (_label, accent) => {
    const { model, shown, answer } = await atTheOldestLoaded(accent);
    model.next();
    await vi.advanceTimersByTimeAsync(16_000);
    expect(shown).toEqual([]);
    expect(model.getSnapshot()).toMatchObject({ phase: "searching", selectedItemId: "row-8" });
    // The oldest come first; a later page holds the one that is next.
    await answer(response(inReplies(2), 2));
    expect(shown).toEqual([]);
    await answer(response(inReplies(5, 8, 9)));
    expect(shown).toEqual(["clear", "row-5"]);
    expect(model.getSnapshot()).toMatchObject({ phase: "ready", occurrence: 2, count: 4 });
  },
);

it("waits at the newest match too, and then goes to the oldest", async () => {
  const { model, shown, answer } = await atTheOldestLoaded();
  model.previous();
  await vi.advanceTimersByTimeAsync(0);
  model.previous();
  await vi.advanceTimersByTimeAsync(1000);
  expect(model.getSnapshot()).toMatchObject({ phase: "searching", selectedItemId: "row-9" });
  await answer(response(inReplies(2, 8, 9)));
  expect(shown).toEqual(["clear", "row-9", "clear", "row-2"]);
});

it("ends the wait when the host fails, and starts over among the loaded matches", async () => {
  const { model, shown, refuse } = await atTheOldestLoaded();
  model.next();
  await refuse();
  expect(shown).toEqual(["clear", "row-9"]);
  expect(model.getSnapshot()).toMatchObject({ phase: "ready", failure: "connection" });
});

it.each([
  ["a press the other way", (model: ChatFindModel) => model.previous(), "row-9"],
  ["a new query", (model: ChatFindModel) => model.setQuery("none"), null],
  ["closing", (model: ChatFindModel) => model.close(), null],
])("gives up the wait on %s", async (_label, change, selectedItemId) => {
  const { model, shown, answer } = await atTheOldestLoaded();
  model.next();
  change(model);
  await vi.advanceTimersByTimeAsync(0);
  await answer(response(selectedItemId ? inReplies(2, 8, 9) : []));
  expect(shown).not.toContain("row-2");
  expect(model.getSnapshot()).toMatchObject({ selectedItemId });
});

it.each([
  ["the match on screen when they type on", "targe", "row-8"],
  ["the first match of other words", "arget", "row-9"],
])("leaves the reader on %s during the wait", async (_label, query, selectedItemId) => {
  const { model, answer } = await atTheOldestLoaded();
  model.next();
  model.setQuery(query);
  await vi.advanceTimersByTimeAsync(1000);
  expect(model.getSnapshot()).toMatchObject({ phase: "ready", selectedItemId });
  await answer(response(inReplies(2, 5, 8, 9)));
  await vi.advanceTimersByTimeAsync(1000);
  expect(model.getSnapshot()).toMatchObject({ phase: "ready", selectedItemId, count: 4 });
});

it("does not start over while loaded messages are still being counted", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  // Every message uses up a turn of the scan.
  let clock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (clock += 10));
  const shown: string[] = [];
  const model = createModel({
    async search() {
      throw new Error("Host disconnected");
    },
    async reveal(id) {
      shown.push(id);
      return { count: 1, occurrence: 0 };
    },
  });
  model.updateHistory("epoch", [message(1), message(2, "none"), message(3)], null);
  model.open();
  model.setQuery("target");
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  expect(model.getSnapshot()).toMatchObject({ phase: "ready", failure: "connection", count: 1 });
  model.next();
  await vi.advanceTimersByTimeAsync(100);
  expect(shown).toEqual(["row-3", "row-1"]);
});

it("shows the match before the one a quick second press waits for", async () => {
  const { model, shown, answer } = await atTheOldestLoaded();
  model.previous();
  await vi.advanceTimersByTimeAsync(0);
  shown.length = 0;
  model.next();
  model.next();
  await vi.advanceTimersByTimeAsync(0);
  expect(shown).toEqual(["clear", "row-8"]);
  expect(model.getSnapshot()).toMatchObject({ phase: "searching", selectedItemId: "row-8" });
  await answer(response(inReplies(2, 8, 9)));
  expect(shown.at(-1)).toBe("row-2");
});

it("counts with the host's number until a loaded message is counted here", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  // Every message uses up a turn of the scan.
  let clock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (clock += 10));
  const model = createModel({
    async search() {
      return response([{ seq: 1, role: "assistant", count: 4 }, ...inReplies(3)]);
    },
  });
  model.updateHistory("epoch", [message(1), message(2, "none"), message(3)], null);
  model.open();
  model.setQuery("target");
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  expect(model.getSnapshot()).toMatchObject({ count: 5, complete: false });
  await vi.advanceTimersByTimeAsync(100);
  expect(model.getSnapshot()).toMatchObject({ count: 2, complete: true });
});

it("fails when the page of a match never brings its message", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const model = createModel({
    async search() {
      return response(inReplies(1));
    },
    async load() {},
  });
  model.updateHistory("epoch", [], null);
  model.open();
  model.setQuery("target");
  await vi.advanceTimersByTimeAsync(4900);
  expect(model.getSnapshot().phase).toBe("loading");
  await vi.advanceTimersByTimeAsync(200);
  expect(model.getSnapshot()).toMatchObject({ phase: "error", failure: "reveal" });
});

it("asks an older host once for letters typed fast", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const asked: string[] = [];
  const model = createModel({
    anyAccent: () => false,
    async search({ text }) {
      asked.push(text);
      return response([]);
    },
  });
  model.updateHistory("epoch", [], null);
  model.open();
  for (const query of ["t", "ta", "tar"]) {
    model.setQuery(query);
    await vi.advanceTimersByTimeAsync(100);
  }
  await vi.advanceTimersByTimeAsync(1000);
  expect(asked).toEqual(["tar"]);
});

it("keeps the match on screen when the host's list arrives, and only moves its position", async () => {
  let answer!: (value: AgentTimelineSearchPayload) => void;
  const model = createModel({
    search: () => new Promise((resolve) => (answer = resolve)),
    load: () => never,
  });
  model.updateHistory("epoch", [message(4)], null);
  model.open();
  model.setQuery("target");
  await expect.poll(() => model.getSnapshot().phase).toBe("ready");
  answer(response(inReplies(1, 4, 9)));
  await searched(model);
  expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-4", occurrence: 1, count: 3 });
});

it("does not skip the first match when Next is pressed before it shows", async () => {
  let show!: () => void;
  const shown = new Promise<void>((resolve) => (show = resolve));
  const model = createModel({
    async reveal() {
      await shown;
      return { count: 1, occurrence: 0 };
    },
  });
  model.updateHistory("epoch", [message(1), message(2)], null);
  model.open();
  model.setQuery("target");
  model.next();
  show();
  await searched(model);
  expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-2", occurrence: 0 });
});

it("stays on a message that still matches while the reader types on, and leaves it otherwise", async () => {
  const model = createModel({});
  model.updateHistory("epoch", [message(1), message(2, "tag"), message(3)], null);
  model.open();
  model.setQuery("ta");
  await searched(model);
  model.previous();
  await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-1");
  await searched(model);
  model.setQuery("tar");
  await searched(model);
  expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-1", occurrence: 1, count: 2 });
  model.setQuery("tag");
  await searched(model);
  expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-2", occurrence: 0, count: 1 });
});

it("reads the page of the next older match ahead, and shows it only on the press", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const calls: string[] = [];
  const model = createModel({
    async search() {
      return response(inReplies(1, 5));
    },
    async readAhead(_epoch, seq) {
      calls.push(`read ${seq}`);
      return async () => {
        calls.push(`show ${seq}`);
        model.updateHistory("epoch", [message(1), message(5)], null);
      };
    },
  });
  model.updateHistory("epoch", [message(5)], null);
  model.open();
  model.setQuery("target");
  await vi.advanceTimersByTimeAsync(5000);
  expect(calls).toEqual(["read 1"]);
  expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-5", count: 2 });
  model.next();
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toEqual(["read 1", "show 1"]);
  expect(model.getSnapshot()).toMatchObject({ phase: "ready", selectedItemId: "row-1" });
});

it.each([
  ["a minute has passed", () => vi.advanceTimersByTimeAsync(60_000)],
  ["a rewind arrived", (model: ChatFindModel) => model.updateHistory("epoch", [message(5)], 3)],
  [
    "find was closed",
    async (model: ChatFindModel) => {
      model.close();
      model.open();
      await vi.advanceTimersByTimeAsync(0);
    },
  ],
])("loads the page anew when %s since it was read ahead", async (_label, change) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const calls: string[] = [];
  const model = createModel({
    async search() {
      return response(inReplies(1, 5));
    },
    async readAhead(_epoch, seq) {
      calls.push(`read ${seq}`);
      return async () => void calls.push(`show ${seq}`);
    },
    async load(_epoch, seq) {
      calls.push(`load ${seq}`);
    },
  });
  model.updateHistory("epoch", [message(5)], null);
  model.open();
  model.setQuery("target");
  await vi.advanceTimersByTimeAsync(1000);
  await change(model);
  model.next();
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toEqual(["read 1", "load 1"]);
});

/** Rows 90 and 91 are loaded; the host also knows matches far up. */
function withFarMatches(answers: (terms: ChatFindTerms) => Promise<AgentTimelineSearchPayload>) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const calls: string[] = [];
  const model = createModel({
    search: (terms) => (terms.text ? answers(terms) : Promise.resolve(response([]))),
    async readAhead(_epoch, seq) {
      calls.push(`read ${seq}`);
      return async () => {
        calls.push(`show ${seq}`);
        model.updateHistory("epoch", [message(seq), message(90), message(91)], null);
      };
    },
    async load(_epoch, seq) {
      calls.push(`load ${seq}`);
    },
  });
  model.updateHistory("epoch", [message(90), message(91)], null);
  return { model, calls };
}
const far = async () => response(inReplies(1, 30, 40, 50, 90, 91));

it("reads the oldest page ahead at the newest match, and shows it on the press down", async () => {
  const { model, calls } = withFarMatches(far);
  await vi.advanceTimersByTimeAsync(5000);
  expect(calls).toEqual([]);
  model.open();
  model.setQuery("target");
  await vi.advanceTimersByTimeAsync(500);
  // The reader's own next match comes first.
  expect(calls).toEqual(["read 50"]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(calls).toEqual(["read 50", "read 1"]);
  model.previous();
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toEqual(["read 50", "read 1", "show 1"]);
  expect(model.getSnapshot()).toMatchObject({ phase: "ready", selectedItemId: "row-1" });
});

it("reads the oldest page one time for a search, not for each letter or step", async () => {
  const { model, calls } = withFarMatches(far);
  model.open();
  for (const query of ["t", "ta", "tar", "targ", "targe", "target"]) {
    model.setQuery(query);
    await vi.advanceTimersByTimeAsync(600);
  }
  expect(calls).not.toContain("read 1");
  await vi.advanceTimersByTimeAsync(1000);
  for (const step of [model.next, model.previous, model.next, model.previous]) {
    step();
    await vi.advanceTimersByTimeAsync(2000);
  }
  expect(calls.filter((call) => call === "read 1")).toHaveLength(1);
  expect(calls).not.toContain("load 1");
});

it("does not read the oldest page away from the newest match", async () => {
  const { model, calls } = withFarMatches(far);
  model.open();
  model.setQuery("target");
  await vi.advanceTimersByTimeAsync(100);
  model.next();
  await vi.advanceTimersByTimeAsync(5000);
  expect(calls).toEqual(["read 50"]);
});

it("reads the oldest page ahead once a slow host has named every match", async () => {
  let answer!: (value: AgentTimelineSearchPayload) => void;
  const { model, calls } = withFarMatches(() => new Promise((resolve) => (answer = resolve)));
  model.open();
  model.setQuery("target");
  await vi.advanceTimersByTimeAsync(3000);
  answer(response(inReplies(1, 30), 30));
  await vi.advanceTimersByTimeAsync(3000);
  expect(calls).toEqual([]);
  answer(response(inReplies(40, 50, 90, 91)));
  await vi.advanceTimersByTimeAsync(3000);
  expect(calls).toEqual(["read 50", "read 1"]);
});

it("reads ahead when the loaded messages are counted after the host has answered", async () => {
  const { model, calls } = withFarMatches(far);
  // One message a turn, and every turn takes long.
  let clock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (clock += 10));
  const texts = Array.from({ length: 80 }, (_, index) => message(index + 100, "none"));
  model.updateHistory("epoch", [message(90), ...texts, message(200)], null);
  const { setTimeout: soon } = globalThis;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) =>
    soon(run, ms === 0 ? 50 : ms)) as typeof setTimeout);
  model.open();
  model.setQuery("target");
  await vi.advanceTimersByTimeAsync(3500);
  expect(calls).not.toContain("read 1");
  await vi.advanceTimersByTimeAsync(3000);
  expect(calls).toContain("read 1");
});

it("keeps searching when a page of old history brings an old rewind", async () => {
  const model = createModel({
    async search() {
      return response(inReplies(1, 9));
    },
    async load() {
      model.updateHistory("epoch", [message(1), message(9)], 5);
    },
  });
  model.updateHistory("epoch", [message(9)], null);
  model.open();
  model.setQuery("target");
  await searched(model);
  model.next();
  await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-1");
  await searched(model);
  expect(model.getSnapshot()).toMatchObject({ count: 2, failure: null });
});

it("never holds the app for long, not even when a press needs a far match", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let clock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  // Reading a message costs time, as parsing one does.
  const slow = (seq: number, text: string): StreamItem =>
    Object.defineProperty(message(seq), "text", {
      get() {
        clock += 1;
        return text;
      },
    });
  let longest = 0;
  const timed = async (work: () => unknown) => {
    const start = clock;
    await work();
    longest = Math.max(longest, clock - start);
  };
  const revealed: string[] = [];
  const model = createModel({
    search: () => never,
    async reveal(id) {
      revealed.push(id);
      // The one in the middle turns out not to show the words.
      return { count: id === "row-100" ? 0 : 1, occurrence: 0 };
    },
  });
  const items = Array.from({ length: 200 }, (_, index) =>
    slow(index + 1, [1, 100, 200].includes(index + 1) ? "target" : "none"),
  );
  model.updateHistory("epoch", items, null);
  model.open();
  await timed(() => model.setQuery("target"));
  await vi.advanceTimersByTimeAsync(0);
  expect(revealed).toEqual(["row-200"]);
  await timed(() => model.next());
  while (revealed.length < 3) await timed(() => vi.advanceTimersToNextTimerAsync());
  expect(revealed).toEqual(["row-200", "row-100", "row-1"]);
  expect(longest).toBeLessThan(20);
});

it("keeps the reader's place inside a message while they type on", async () => {
  const model = createModel({
    async reveal(_id, _terms, occurrence) {
      return { count: 3, occurrence: occurrence < 0 ? 2 : occurrence };
    },
  });
  model.updateHistory("epoch", [message(1, "target target target")], null);
  model.open();
  model.setQuery("targ");
  await searched(model);
  model.next();
  await searched(model);
  model.next();
  await expect.poll(() => model.getSnapshot()).toMatchObject({ phase: "ready", occurrence: 2 });
  model.setQuery("targe");
  await searched(model);
  expect(model.getSnapshot()).toMatchObject({ occurrence: 2, count: 3 });
});

it("searches a cached chat offline when its epoch is not known", async () => {
  const model = createModel({
    async search() {
      throw new Error("Host disconnected");
    },
  });
  model.updateHistory(null, [message(1), message(2)], null);
  model.open();
  model.setQuery("target");
  await expect.poll(() => model.getSnapshot().phase).toBe("ready");
  await expect.poll(() => model.getSnapshot().failure).toBe("connection");
  expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-2", count: 2 });
});

it("tries a match the page does not show once, however much its message grows", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let reveals = 0;
  let answer!: (value: AgentTimelineSearchPayload) => void;
  const model = createModel({
    search: ({ text }) =>
      text ? new Promise((resolve) => (answer = resolve)) : Promise.resolve(response([])),
    async reveal() {
      reveals += 1;
      return { count: 0, occurrence: 0 };
    },
  });
  model.updateHistory("epoch", [message(1)], null);
  model.open();
  model.setQuery("target");
  for (let chunk = 1; chunk <= 5; chunk += 1) {
    await vi.advanceTimersByTimeAsync(400);
    model.updateHistory("epoch", [message(1, `target${" more".repeat(chunk)}`)], null);
  }
  await vi.advanceTimersByTimeAsync(400);
  expect(reveals).toBe(1);
  expect(model.getSnapshot().phase).toBe("searching");
  answer(response([]));
  await vi.advanceTimersByTimeAsync(0);
  expect(model.getSnapshot()).toMatchObject({ phase: "ready", selectedItemId: null });
});

it("counts a long reply less often while it streams", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let clock = 0;
  let reads = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  const model = createModel({});
  const grow = (chunk: number) => {
    const text = `target ${chunk}`;
    const reply = Object.defineProperty(message(1), "text", {
      get() {
        clock += 20;
        reads += 1;
        return text;
      },
    });
    model.updateHistory("epoch", [reply], null);
  };
  grow(0);
  model.open();
  model.setQuery("target");
  await vi.advanceTimersByTimeAsync(300);
  const once = reads;
  for (let chunk = 1; chunk <= 40; chunk += 1) {
    grow(chunk);
    await vi.advanceTimersByTimeAsync(100);
  }
  // Four seconds of streaming would be thirteen counts, one every 300 ms.
  expect(reads - once).toBeLessThanOrEqual(once * 4);
  await vi.advanceTimersByTimeAsync(5000);
  expect(model.getSnapshot()).toMatchObject({ phase: "ready", count: 1 });
});

it("asks a fast host two questions at a time, and only the newest one after that", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const asked: string[] = [];
  const answers: Array<(value: AgentTimelineSearchPayload) => void> = [];
  const model = createModel({
    search({ text }) {
      asked.push(text);
      return new Promise((resolve) => answers.push(resolve));
    },
  });
  model.updateHistory("epoch", [], null);
  model.open();
  for (const query of ["tar", "targ", "targe", "target"]) model.setQuery(query);
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toEqual(["", "tar"]);
  answers[0]!(response([]));
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toEqual(["", "tar", "target"]);
});

/** Row 5 is loaded. `asked` holds every question but the empty one. */
function askedOf(anyAccent = true) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const asked: string[] = [];
  const model = createModel({
    anyAccent: () => anyAccent,
    async search({ text }) {
      if (text) asked.push(text);
      return response(inReplies(1, 5));
    },
    async load() {
      model.updateHistory("epoch", [message(1), message(5)], null);
    },
  });
  model.updateHistory("epoch", [message(5)], null);
  model.open();
  return { model, asked };
}

it("shows a loaded match of two letters at once and asks the host after a short rest", async () => {
  const { model, asked } = askedOf();
  model.setQuery("ta");
  await vi.advanceTimersByTimeAsync(0);
  expect(model.getSnapshot()).toMatchObject({ phase: "ready", selectedItemId: "row-5" });
  await vi.advanceTimersByTimeAsync(149);
  expect(asked).toEqual([]);
  expect(model.getSnapshot()).toMatchObject({ count: 1, complete: false });
  await vi.advanceTimersByTimeAsync(1);
  expect(asked).toEqual(["ta"]);
  expect(model.getSnapshot()).toMatchObject({ count: 2, complete: true });
});

it("asks only from the third letter on when they are typed quickly", async () => {
  const { model, asked } = askedOf();
  for (const query of ["t", "ta", "tar", "targ"]) {
    model.setQuery(query);
    await vi.advanceTimersByTimeAsync(80);
  }
  await vi.advanceTimersByTimeAsync(1000);
  expect(asked).toEqual(["tar", "targ"]);
});

it.each([
  ["next", true],
  ["previous", true],
  ["next", false],
] as const)("asks at once on %s, and only once (fast host: %s)", async (press, isFast) => {
  const { model, asked } = askedOf(isFast);
  model.setQuery("ta");
  await vi.advanceTimersByTimeAsync(20);
  model[press]();
  expect(asked).toEqual(["ta"]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(asked).toEqual(["ta"]);
  expect(model.getSnapshot()).toMatchObject({ phase: "ready", selectedItemId: "row-1" });
});

it("does not ask for letters that were cleared or left during the rest", async () => {
  const { model, asked } = askedOf();
  model.setQuery("ta");
  model.setQuery("");
  model.next();
  model.setQuery("ta");
  model.close();
  model.next();
  await vi.advanceTimersByTimeAsync(1000);
  expect(asked).toEqual([]);
});

it("asks an older host one question at a time, and only the newest one after that", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const asked: string[] = [];
  const answers: Array<(value: AgentTimelineSearchPayload) => void> = [];
  const model = createModel({
    anyAccent: () => false,
    search({ text }) {
      asked.push(text);
      return new Promise((resolve) => answers.push(resolve));
    },
  });
  model.updateHistory("epoch", [], null);
  model.open();
  model.setQuery("t");
  await vi.advanceTimersByTimeAsync(1000);
  expect(asked).toEqual(["t"]);
  model.setQuery("ta");
  await vi.advanceTimersByTimeAsync(1000);
  model.setQuery("tar");
  await vi.advanceTimersByTimeAsync(1000);
  expect(asked).toEqual(["t"]);
  answers[0]!(response(inReplies(1)));
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toEqual(["t", "tar"]);
  answers[1]!(response([]));
  await vi.advanceTimersByTimeAsync(0);
  expect(model.getSnapshot()).toMatchObject({ query: "tar", count: 0 });
});

it("leaves the reader in place when a message that matches arrives after nothing was found", async () => {
  const model = createModel({});
  model.updateHistory("epoch", [message(1, "none")], null);
  model.open();
  model.setQuery("target");
  await searched(model);
  model.updateHistory("epoch", [message(1, "none"), message(2)], null);
  await expect.poll(() => model.getSnapshot().count).toBe(1);
  expect(model.getSnapshot()).toMatchObject({ phase: "ready", selectedItemId: null });
  model.next();
  await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-2");
});

it("searches a response merged across suppressed tasks once", async () => {
  const source = [
    { type: "assistant_message" as const, text: "first **target** " },
    {
      type: "tool_call" as const,
      callId: "task",
      name: "TaskCreate",
      status: "completed" as const,
      detail: { type: "unknown" as const, input: {}, output: null },
      error: null,
    },
    { type: "assistant_message" as const, text: "second target" },
  ];
  const history = hydrateStreamState(
    source.map((item, index) => ({
      event: { type: "timeline" as const, provider: "claude" as const, item },
      timestamp: new Date(0),
      timelineCursor: { epoch: "epoch", seq: index + 1, anchorSeq: index + 1 },
    })),
    { source: "canonical" },
  );
  expect(history).toHaveLength(1);
  const loaded: number[] = [];
  const revealed: number[] = [];
  const model = createModel({
    async search() {
      return response(inReplies(1, 3));
    },
    async load(_epoch, seq) {
      loaded.push(seq);
      model.updateHistory("epoch", history, null);
    },
    async reveal(_id, _terms, occurrence) {
      revealed.push(occurrence);
      return { count: 2, occurrence: occurrence < 0 ? 1 : occurrence };
    },
  });
  model.updateHistory("epoch", [], null);
  model.open();
  model.setQuery("target");
  await searched(model);
  expect(model.getSnapshot()).toMatchObject({ occurrence: 0, count: 2 });
  model.next();
  await expect.poll(() => model.getSnapshot().occurrence).toBe(1);
  await searched(model);
  model.next();
  await searched(model);
  expect(model.getSnapshot().occurrence).toBe(0);
  expect(revealed).toEqual([-1, 0, -1]);
  expect(loaded).toHaveLength(1);
});

it("skips a match the message does not display", async () => {
  const revealed: string[] = [];
  const model = createModel({
    async search() {
      return response(inReplies(1, 2));
    },
    async reveal(id) {
      revealed.push(id);
      return { count: id === "row-2" ? 0 : 1, occurrence: 0 };
    },
  });
  model.updateHistory("epoch", [message(1), message(2)], null);
  model.open();
  model.setQuery("target");
  await searched(model);
  expect(revealed).toEqual(["row-2", "row-1"]);
  expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-1", occurrence: 0, count: 1 });
});

it("ignores replies after closing and does not navigate", async () => {
  let finish!: (value: AgentTimelineSearchPayload) => void;
  const calls: string[] = [];
  const model = createModel({
    search({ text }) {
      if (text) calls.push("search");
      return new Promise((resolve) => (finish = resolve));
    },
    async load() {
      calls.push("load");
    },
    async reveal() {
      calls.push("reveal");
      return { count: 1, occurrence: 0 };
    },
  });
  model.updateHistory("epoch", [], null);
  model.open();
  model.setQuery("target");
  model.close();
  finish(response(inReplies(1)));
  await Promise.resolve();
  expect(calls).toEqual(["search"]);
  expect(model.getSnapshot()).toMatchObject({ open: false, phase: "idle" });
});

it("retains a failed search for retry and distinguishes failure from zero matches", async () => {
  let disconnected = true;
  const model = createModel({
    async search() {
      if (disconnected) throw new Error("Host disconnected");
      return response([]);
    },
  });
  model.updateHistory("epoch", [], null);
  model.open();
  model.setQuery("target");
  await expect.poll(() => model.getSnapshot().phase).toBe("error");
  expect(model.getSnapshot().failure).toBe("connection");
  disconnected = false;
  model.retry();
  await searched(model);
  expect(model.getSnapshot()).toMatchObject({ count: 0, failure: null });
});

it("keeps the loaded matches usable when the host cannot be asked, and says so", async () => {
  const model = createModel({
    async search() {
      throw new Error("Host disconnected");
    },
  });
  model.updateHistory("epoch", [message(1), message(2)], null);
  model.open();
  model.setQuery("target");
  await expect.poll(() => model.getSnapshot().failure).toBe("connection");
  await expect.poll(() => model.getSnapshot().phase).toBe("ready");
  model.next();
  await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-1");
  expect(model.getSnapshot()).toMatchObject({ count: 2, complete: false, failure: "connection" });
});

// `load` is a host RPC like `search`, so its failure is a connection failure and the
// widget must say so rather than blaming the reveal.
it("reports a failed timeline load as a connection failure", async () => {
  const model = createModel({
    async search() {
      return response(inReplies(1));
    },
    async load() {
      throw new Error("Host disconnected");
    },
  });
  model.updateHistory("epoch", [], null);
  model.open();
  model.setQuery("target");
  await expect.poll(() => model.getSnapshot().phase).toBe("error");
  expect(model.getSnapshot().failure).toBe("connection");
});

it("reports a search result that outlived its epoch as a changed history", async () => {
  const model = createModel({});
  model.updateHistory("epoch", [message(1)], null);
  model.open();
  model.setQuery("target");
  await searched(model);
  model.updateHistory("epoch-2", [message(1)], null);
  expect(model.getSnapshot()).toMatchObject({ phase: "error", failure: "historyChanged" });
});

it("stops a search still receiving pages when a rewind lands between them", async () => {
  let pages = 0;
  let releaseSecondPage!: () => void;
  const secondPage = new Promise<void>((resolve) => (releaseSecondPage = resolve));
  const model = createModel({
    async search({ text }, cursor) {
      if (!text) return response([]);
      pages += 1;
      if (cursor === undefined) return response(inReplies(1), 1);
      await secondPage;
      return response(inReplies(2));
    },
  });
  model.updateHistory("epoch", [message(1), message(2)], null);
  model.open();
  model.setQuery("target");
  await expect.poll(() => pages).toBe(2);
  model.updateHistory("epoch", [message(1)], 3);
  releaseSecondPage();
  await Promise.resolve();
  expect(model.getSnapshot()).toMatchObject({
    phase: "error",
    failure: "historyChanged",
    selectedItemId: null,
  });
});

it.each([
  ["the first match", null],
  ["Next", "next"],
  ["Previous", "previous"],
] as const)("reports a rewind after %s as a changed history", async (_label, step) => {
  const model = createModel({
    async search() {
      return response(inReplies(1, 2));
    },
  });
  model.updateHistory("epoch", [message(1), message(2)], null);
  model.open();
  model.setQuery("target");
  await searched(model);
  if (step) {
    model[step]();
    await searched(model);
  }
  expect(model.getSnapshot().selectedItemId).toBe(step ? "row-1" : "row-2");
  // Another client rewinds the turn holding a match; the epoch stays.
  model.updateHistory("epoch", [message(1)], 3);
  expect(model.getSnapshot()).toMatchObject({
    phase: "error",
    failure: "historyChanged",
    selectedItemId: null,
  });
});

it("stops a pending Next when a rewind lands before it reveals", async () => {
  let reveals = 0;
  let revealSecond!: () => void;
  const secondReveal = new Promise<void>((resolve) => (revealSecond = resolve));
  const model = createModel({
    async reveal() {
      reveals += 1;
      if (reveals > 1) await secondReveal;
      return { count: 1, occurrence: 0 };
    },
  });
  model.updateHistory("epoch", [message(1), message(2)], null);
  model.open();
  model.setQuery("target");
  await searched(model);
  model.next();
  expect(reveals).toBe(2);
  model.updateHistory("epoch", [message(1)], 3);
  revealSecond();
  await Promise.resolve();
  expect(model.getSnapshot()).toMatchObject({
    phase: "error",
    failure: "historyChanged",
    selectedItemId: null,
  });
});

it("can load a search location before the initial chat history has arrived", async () => {
  const model = createModel({
    async search() {
      return response(inReplies(1));
    },
    async load() {
      model.updateHistory("epoch", [message(1)], null);
    },
  });
  model.updateHistory(null, [], null);
  model.open();
  model.setQuery("target");
  await searched(model);
  expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-1", count: 1, failure: null });
});

// The scope of the search is the whole chat, so the position spans every located
// message: an estimate until a message is on screen, the rendered count after.
it("reports the position across the whole chat and corrects it with rendered counts", async () => {
  const model = createModel({
    async reveal(id, _terms, occurrence) {
      const count = id === "row-1" ? 1 : 2;
      return { count, occurrence: occurrence < 0 ? count - 1 : occurrence };
    },
  });
  const items = [message(1, "target target target"), message(2, "target target")];
  model.updateHistory("epoch", items, null);
  model.open();
  model.setQuery("target");
  await searched(model);
  expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-2", occurrence: 0, count: 5 });
  model.next();
  await expect.poll(() => model.getSnapshot().occurrence).toBe(1);
  await searched(model);
  expect(model.getSnapshot().count).toBe(5);
  model.next();
  await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-1");
  await searched(model);
  expect(model.getSnapshot()).toMatchObject({ occurrence: 2, count: 3 });
  model.previous();
  await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-2");
  expect(model.getSnapshot()).toMatchObject({ occurrence: 1, count: 3 });
});

// COMPAT(timelineSearchCount): a host that reports no counts is worth one match per
// located message until the message is loaded and counted here.
it("counts one match per message from a host that reports no counts", async () => {
  const model = createModel({
    async search() {
      return response([
        { seq: 1, role: "assistant" },
        { seq: 2, role: "assistant" },
      ]);
    },
    load: () => never,
    async reveal(_id, _terms, occurrence) {
      return { count: 2, occurrence: occurrence < 0 ? 1 : occurrence };
    },
  });
  model.updateHistory("epoch", [message(2, "target target")], null);
  model.open();
  model.setQuery("target");
  await searched(model);
  expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-2", occurrence: 0, count: 3 });
});

it("lands on a known match without opening find, loading the message first", async () => {
  const loaded: number[] = [];
  const revealed: Array<{ id: string; text: string }> = [];
  const model = createModel({
    async search() {
      throw new Error("Landing never searches");
    },
    async load(_epoch, seq) {
      loaded.push(seq);
      model.updateHistory("epoch", [message(4), message(9)], null);
    },
    async reveal(id, { text }) {
      revealed.push({ id, text });
      return { count: 1, occurrence: 0 };
    },
  });
  model.updateHistory("epoch", [message(9)], null);
  model.land({ query: "Đặng", epoch: "epoch", seq: 4, role: "assistant" });
  await expect.poll(() => model.getSnapshot().phase).toBe("ready");
  expect(loaded).toEqual([4]);
  expect(revealed).toEqual([{ id: "row-4", text: "Đặng" }]);
  expect(model.getSnapshot()).toMatchObject({ open: false, selectedItemId: "row-4" });
  model.close();
  expect(model.getSnapshot().selectedItemId).toBeNull();
});
