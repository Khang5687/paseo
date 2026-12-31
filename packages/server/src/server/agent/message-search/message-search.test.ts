import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTurn } from "node:timers/promises";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  nat,
  oneof,
  record as recordOf,
  constant,
  uniqueArray,
} from "fast-check";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { measureMainThreadWork } from "../../../test-utils/main-thread-work.js";
import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { DaemonDatabase } from "../../database/index.js";
import type { AgentTimelineItem } from "../agent-sdk-types.js";
import { toAgentRow } from "../agent-row.js";
import type { StoredAgentRecord } from "../agent-storage.js";
import { AgentTimeline, createStoredAgentTimeline, type TimelineEntry } from "../timeline/index.js";
import { openTestTimelineDatabase, readAllTimelineRows } from "../timeline/testing.js";
import type { AgentMessagesCopyPut } from "@getpaseo/client/internal/daemon-client";
import { MessageSearch, type MessageCopyTarget, type MessageSearchDeps } from "./index.js";

const TIMESTAMP = "2026-12-01T10:00:00.000Z";
const homes: string[] = [];
const searches: MessageSearch[] = [];

afterEach(async () => {
  for (const search of searches.splice(0)) await search.close();
  for (const home of homes.splice(0)) removeTempDirSync(home);
});

function entry(item: AgentTimelineItem, at = TIMESTAMP): TimelineEntry {
  return { item, timestamp: at, turnId: "t1" };
}

function record(id: string, fields: Partial<StoredAgentRecord> = {}): StoredAgentRecord {
  return {
    id,
    provider: "claude",
    cwd: "/tmp",
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
    title: `Chat ${id}`,
    labels: {},
    metadata: {},
    lastStatus: "idle",
    ...fields,
  } as StoredAgentRecord;
}

interface Fixture {
  home: string;
  database: DaemonDatabase;
  timeline: AgentTimeline;
  records: Map<string, StoredAgentRecord>;
  open(): Promise<MessageSearch>;
}

/** A source host pushing its copy straight into `target`, recording every put. */
interface CopyLink {
  sourceServerId: string;
  target: () => MessageSearch;
  puts: AgentMessagesCopyPut[];
}

function bridge(link: CopyLink): MessageCopyTarget {
  return {
    getMessageCopyState: async () => ({
      requestId: "r",
      error: null,
      ...link.target().copyState(link.sourceServerId),
    }),
    putMessageCopy: async (put) => {
      link.puts.push(put);
      return link.target().applyCopy(link.sourceServerId, put);
    },
  };
}

function fixture(copyTo?: CopyLink): Fixture {
  const home = createTempDirSync("paseo-message-search-", {
    cleanup: "manual",
  });
  homes.push(home);
  const database = openTestTimelineDatabase();
  const records = new Map<string, StoredAgentRecord>();
  const deps: MessageSearchDeps = {
    paseoHome: home,
    timelineDatabase: database,
    agentManager: {
      listAgents: () => [],
      getAgent: () => null,
    } as unknown as MessageSearchDeps["agentManager"],
    agentStorage: {
      listAll: async () => [...records.values()],
      listRows: async () => [...records.values()].map(toAgentRow),
    } as unknown as MessageSearchDeps["agentStorage"],
    listWorkspaces: async () => [],
    listProjects: async () => [],
    backfillEnabled: () => false,
    ...(copyTo
      ? {
          copies: {
            targetServerId: async () => "omen",
            useTarget: (_serverId, action) => action(bridge(copyTo)),
          },
        }
      : {}),
    logger: createTestLogger(),
  };
  return {
    home,
    database,
    timeline: createStoredAgentTimeline(database),
    records,
    open: async () => {
      const search = (await MessageSearch.open(deps))!;
      searches.push(search);
      return search;
    },
  };
}

async function chat(f: Fixture, agentId: string, entries: TimelineEntry[]): Promise<void> {
  f.records.set(agentId, f.records.get(agentId) ?? record(agentId));
  await f.timeline.create({ agentId });
  await f.timeline.append({ agentId }, entries);
}

function marked(snippet: string, ranges: { start: number; end: number }[]): string[] {
  return ranges.map((range) => snippet.slice(range.start, range.end));
}

describe("MessageSearch", () => {
  it("finds part of a word that arrived split across streamed chunks", async () => {
    const f = fixture();
    await chat(f, "a1", [
      entry({
        type: "user_message",
        text: "Where is the ticket?",
        messageId: "m1",
      }),
      entry({ type: "assistant_message", text: "It is in libre" }),
      entry({ type: "assistant_message", text: "desk, column two." }),
    ]);
    const page = await (await f.open()).search({ requestId: "r", query: "desk" });
    expect(page.results).toHaveLength(1);
    const [result] = page.results;
    expect(result.agentId).toBe("a1");
    expect(result.hit.role).toBe("assistant");
    expect(result.hit.snippet).toContain("libredesk");
    expect(marked(result.hit.snippet, result.hit.ranges)).toEqual(["desk"]);
    expect(page.indexing).toMatchObject({ indexed: 1, total: 1 });
  });

  it("ignores accents and case, and marks the original characters", async () => {
    const f = fixture();
    await chat(f, "a1", [
      entry({
        type: "user_message",
        text: "Đường đến Hà Nội rất xa",
        messageId: "m1",
      }),
    ]);
    const page = await (await f.open()).search({ requestId: "r", query: "duong HA noi" });
    expect(page.results).toHaveLength(1);
    expect(marked(page.results[0].hit.snippet, page.results[0].hit.ranges)).toEqual([
      "Đường",
      "Hà",
      "Nội",
    ]);
  });

  it("requires every word, and matches words shorter than three characters", async () => {
    const f = fixture();
    await chat(f, "a1", [
      entry({
        type: "user_message",
        text: "go build the app",
        messageId: "m1",
      }),
    ]);
    await chat(f, "a2", [entry({ type: "user_message", text: "build the docs", messageId: "m2" })]);
    const search = await f.open();
    const both = await search.search({ requestId: "r", query: "build" });
    expect(both.results.map((result) => result.agentId).sort()).toEqual(["a1", "a2"]);
    const short = await search.search({ requestId: "r", query: "go build" });
    expect(short.results.map((result) => result.agentId)).toEqual(["a1"]);
  });

  it("finds a word typed with a typo when nothing matches exactly", async () => {
    const f = fixture();
    await chat(f, "a1", [
      entry({
        type: "user_message",
        text: "deploy the libredesk server",
        messageId: "m1",
      }),
    ]);
    const page = await (await f.open()).search({ requestId: "r", query: "libredsk" });
    expect(page.results.map((result) => result.agentId)).toEqual(["a1"]);
    expect(marked(page.results[0].hit.snippet, page.results[0].hit.ranges)).toEqual(["libredesk"]);
  });

  it("returns one result per chat with its match count, newest chat first", async () => {
    const f = fixture();
    await chat(f, "old", [
      entry({ type: "user_message", text: "fix the parser", messageId: "m1" }, TIMESTAMP),
      entry({ type: "assistant_message", text: "The parser is fixed." }, TIMESTAMP),
    ]);
    await chat(f, "new", [
      entry(
        { type: "user_message", text: "parser again", messageId: "m2" },
        "2026-12-05T00:00:00Z",
      ),
    ]);
    const page = await (await f.open()).search({ requestId: "r", query: "parser" });
    expect(page.results.map((result) => [result.agentId, result.moreCount])).toEqual([
      ["new", 0],
      ["old", 1],
    ]);
  });

  it("shows each chat's best ranked message, and the newest of equal ones", async () => {
    const f = fixture();
    const later = "2026-12-02T00:00:00.000Z";
    await chat(f, "ranked", [
      entry({ type: "user_message", text: "parser parser parser", messageId: "m1" }),
      entry({ type: "assistant_message", text: `The parser ${"and more ".repeat(40)}` }, later),
    ]);
    await chat(f, "equal", [
      entry({ type: "user_message", text: "parser now", messageId: "m2" }),
      entry({ type: "assistant_message", text: "Something else." }),
      entry({ type: "user_message", text: "parser now", messageId: "m3" }, later),
    ]);
    await chat(f, "short", [
      entry({ type: "user_message", text: "go go go", messageId: "m4" }),
      entry({ type: "assistant_message", text: "Letting go of it." }, later),
    ]);
    const search = await f.open();
    const hits = async (query: string) =>
      new Map(
        (await search.search({ requestId: "r", query })).results.map(({ agentId, hit }) => [
          agentId,
          [hit.role, hit.at],
        ]),
      );
    expect(await hits("parser")).toEqual(
      new Map([
        ["ranked", ["user", TIMESTAMP]],
        ["equal", ["user", later]],
      ]),
    );
    // The index cannot rank words this short, so the newest message is shown.
    expect(await hits("go")).toEqual(new Map([["short", ["assistant", later]]]));
  });

  it("keeps the daemon's thread free while it looks through a long word list", async () => {
    const f = fixture();
    await chat(f, "a1", [entry({ type: "user_message", text: "fix the parser", messageId: "m1" })]);
    const search = await f.open();
    // The first search brings the index up to date.
    await search.search({ requestId: "r", query: "parser" });
    const index = new DatabaseSync(path.join(f.home, "search", "messages.db"));
    index.exec(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200000) " +
        "INSERT INTO message_search_words SELECT printf('parse%08d', i) FROM n",
    );
    index.close();
    const { result, blockingMs } = await measureMainThreadWork("typo search", () =>
      search.search({ requestId: "r", query: "praser" }),
    );
    expect(result.results.map((found) => found.agentId)).toEqual(["a1"]);
    expect(blockingMs).toBeLessThan(50);
  });

  it("ends a search that is still running when it closes", async () => {
    const f = fixture();
    await chat(f, "a1", [entry({ type: "user_message", text: "fix the parser", messageId: "m1" })]);
    const search = await f.open();
    await search.search({ requestId: "r", query: "parser" });
    const running = search.search({ requestId: "r", query: "parser" });
    const ended = expect(running).rejects.toThrow("Search is not available on this host");
    await nextTurn();
    await search.close();
    await ended;
  });

  it("filters archived and internal chats, and by author", async () => {
    const f = fixture();
    await chat(f, "live", [
      entry({ type: "user_message", text: "release notes", messageId: "m1" }),
    ]);
    await chat(f, "gone", [entry({ type: "assistant_message", text: "release notes" })]);
    await chat(f, "hidden", [
      entry({ type: "user_message", text: "release notes", messageId: "m3" }),
    ]);
    f.records.set("gone", record("gone", { archivedAt: TIMESTAMP }));
    f.records.set("hidden", record("hidden", { internal: true }));
    const search = await f.open();
    const ids = async (filter: Parameters<MessageSearch["search"]>[0]["filter"]) =>
      (await search.search({ requestId: "r", query: "release", filter })).results
        .map((result) => result.agentId)
        .sort();
    expect(await ids(undefined)).toEqual(["gone", "live"]);
    expect(await ids({ archived: "hide" })).toEqual(["live"]);
    expect(await ids({ archived: "only" })).toEqual(["gone"]);
    expect(await ids({ author: "assistant" })).toEqual(["gone"]);
  });

  it("follows messages that grow, histories that are replaced, and histories that are deleted", async () => {
    const f = fixture();
    await chat(f, "a1", [entry({ type: "assistant_message", text: "Working on it" })]);
    const search = await f.open();
    expect((await search.search({ requestId: "r", query: "finished" })).results).toEqual([]);

    await f.timeline.append({ agentId: "a1" }, [
      entry({ type: "assistant_message", text: ", finished now" }),
    ]);
    expect((await search.search({ requestId: "r", query: "finished" })).results).toHaveLength(1);

    await f.timeline.create(
      { agentId: "a1" },
      { entries: [entry({ type: "assistant_message", text: "Fresh start" })] },
    );
    expect((await search.search({ requestId: "r", query: "finished" })).results).toEqual([]);
    expect((await search.search({ requestId: "r", query: "fresh" })).results).toHaveLength(1);

    await f.timeline.delete({ agentId: "a1" });
    expect((await search.search({ requestId: "r", query: "fresh" })).results).toEqual([]);
  });

  it("starts a new index when the file cannot be read", async () => {
    const f = fixture();
    await chat(f, "a1", [entry({ type: "user_message", text: "rebuild me", messageId: "m1" })]);
    const first = await f.open();
    expect((await first.search({ requestId: "r", query: "rebuild" })).results).toHaveLength(1);
    await first.close();
    searches.splice(searches.indexOf(first), 1);
    const file = path.join(f.home, "search", "messages.db");
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
    writeFileSync(file, "not a database");
    const second = await f.open();
    expect((await second.search({ requestId: "r", query: "rebuild" })).results).toHaveLength(1);
  });
});

describe("MessageSearch find in one chat", () => {
  const scope = { agentId: "a1" };

  /** What the slow road says: every row read, every reply parsed. */
  async function wholeTimeline(f: Fixture, query: string, anyAccent: boolean, cursor?: number) {
    const { locations, nextCursor } = await f.timeline.search(scope, { query, anyAccent, cursor });
    return { locations, nextCursor };
  }

  // Pieces of real replies, cut where a stream could cut them.
  const PIECES = [
    "one target",
    "\n",
    "\n\n",
    "\r\n",
    " ",
    "**bold** target",
    "[target &amp; link](https://target.example)",
    "- target\n- one\n",
    "```ts\none target\n\ntarget\n```\n",
    "`one`",
    "| one | target |\n| - | - |\n| target | one |\n",
    "Đường được đi",
    "e\u0302\u0301 duoc",
    "İSTANBUL ſ K ß",
    "😀target",
    "\0",
    "\0target",
    "<b>one</b>",
  ] as const;
  const QUERIES = [
    "target",
    "one target",
    "target target",
    "target one",
    "TARGET   ONE",
    "duoc",
    "được",
    "duong duoc",
    "e",
    "s",
    "i",
    "link",
    "& link",
    "**",
    "<b>",
    "😀",
    "  ",
    "nowhere",
  ] as const;

  const steps = array(
    oneof(
      recordOf({ kind: constant("prompt" as const), text: constantFrom(...PIECES) }),
      recordOf({
        kind: constant("reply" as const),
        chunks: array(constantFrom(...PIECES), { minLength: 1, maxLength: 5 }),
        newMessage: boolean(),
        interruptedBy: constantFrom("nothing", "tool_call", "reasoning", "notification"),
      }),
      recordOf({ kind: constant("rewind" as const), to: nat() }),
      recordOf({ kind: constant("switchProvider" as const) }),
      recordOf({ kind: constant("replaceHistory" as const) }),
      recordOf({ kind: constant("find" as const) }),
    ),
    { minLength: 1, maxLength: 14 },
  );

  it("lists exactly what reading the whole chat lists, whatever happened to its history", async () => {
    await assertProperty(
      asyncProperty(
        steps,
        uniqueArray(constantFrom(...QUERIES), { minLength: 1, maxLength: 4 }),
        boolean(),
        async (history, queries, anyAccent) => {
          const f = fixture();
          await f.timeline.create(scope);
          const search = await f.open();
          let sent: string[] = [];
          let serial = 0;

          const compare = async () => {
            for (const query of queries) {
              const found = await search.findInChat({ ...scope, query, anyAccent });
              const head = (await f.timeline.describe(scope))!;
              expect(found).toEqual({
                head: { epoch: head.epoch, retirementCount: head.retirementCount },
                page: await wholeTimeline(f, query, anyAccent),
              });
            }
          };

          for (const step of history) {
            serial += 1;
            if (step.kind === "prompt") {
              sent.push(`m${serial}`);
              await f.timeline.append(scope, [
                {
                  item: { type: "user_message", text: step.text, messageId: `m${serial}` },
                  turnId: `t${serial}`,
                },
              ]);
            } else if (step.kind === "reply") {
              const messageId = step.newMessage ? { messageId: `r${serial}` } : {};
              for (const [index, text] of step.chunks.entries()) {
                await f.timeline.append(scope, [
                  entry({ type: "assistant_message", text, ...messageId }),
                ]);
                if (index === 0 && step.interruptedBy !== "nothing") {
                  await f.timeline.append(scope, [entry(interruption(step.interruptedBy, serial))]);
                }
              }
            } else if (step.kind === "rewind") {
              if (sent.length === 0) continue;
              const target = step.to % sent.length;
              await rewind(f, sent[target]);
              sent = sent.slice(0, target);
            } else if (step.kind === "switchProvider") {
              await switchProvider(f, `s${serial}`);
              sent = [];
            } else if (step.kind === "replaceHistory") {
              const entries: TimelineEntry[] = [];
              for (const { item } of await readAllTimelineRows(f.timeline, scope))
                entries.push(entry(item));
              await f.timeline.create(scope, { entries: entries.slice(1) });
              sent = [];
            } else {
              await compare();
            }
          }
          await compare();
          await search.close();
          searches.splice(searches.indexOf(search), 1);
        },
      ),
      { numRuns: 60 },
    );
  }, 60_000);

  it("indexes a chat it does not hold yet before it answers, for every search that waits", async () => {
    const f = fixture();
    const long = `${"filler ".repeat(200)}\n\n- one\n- needle\n`;
    await chat(
      f,
      "a1",
      Array.from({ length: 1200 }, (_, index) => [
        entry({ type: "user_message", text: `question ${index}`, messageId: `m${index}` }),
        entry({ type: "assistant_message", text: long, messageId: `r${index}` }),
      ]).flat(),
    );
    const search = await f.open();
    const found = await Promise.all(
      ["n", "ne", "needle"].map((query) => search.findInChat({ ...scope, query })),
    );
    expect(found[2]!.page).toEqual(await wholeTimeline(f, "needle", false));
    expect(found[2]!.page.locations).toHaveLength(1200);
  });

  it("does not find messages a rewind took out after the last search", async () => {
    const f = fixture();
    await chat(f, "a1", prompts(2, "one target"));
    const search = await f.open();
    const before = (await search.findInChat({ ...scope, query: "target" }))!;
    expect(before.page.locations).toHaveLength(2);
    await rewind(f, "m2");
    const after = (await search.findInChat({ ...scope, query: "target" }))!;
    expect(after.page.locations).toEqual(before.page.locations.slice(0, 1));
    expect(after.head).not.toEqual(before.head);
  });

  it("goes on in a second page when more than 5,000 messages match", async () => {
    const f = fixture();
    await chat(f, "a1", prompts(5002, "target"));
    const search = await f.open();
    const first = (await search.findInChat({ ...scope, query: "target" }))!.page;
    expect(first.locations).toHaveLength(5000);
    expect(first.nextCursor).toBe(5000);
    const second = await search.findInChat({ ...scope, query: "target", cursor: 5000 });
    expect(second!.page).toEqual({
      locations: [
        { seq: 5001, role: "user", count: 1 },
        { seq: 5002, role: "user", count: 1 },
      ],
      nextCursor: null,
    });
  });

  it("tells a line break inside a block from the end of a block, also once the reply grew", async () => {
    const f = fixture();
    await chat(f, "a1", [entry({ type: "assistant_message", text: "one\ntarget" })]);
    const search = await f.open();
    const count = async () =>
      (await search.findInChat({ ...scope, query: "one target" }))!.page.locations[0].count;
    expect(await count()).toBe(1);
    await f.timeline.append(scope, [
      entry({ type: "assistant_message", text: "\n\n- one\n- target one\n  target" }),
    ]);
    expect(await count()).toBe(2);
  });

  it("finds words at the very start of a block, and after a NUL", async () => {
    const f = fixture();
    await chat(f, "a1", [
      entry({ type: "user_message", text: "\0target", messageId: "m1" }),
      entry({ type: "assistant_message", text: "target\n\ntarget target" }),
    ]);
    const search = await f.open();
    const counts = async (query: string) =>
      (await search.findInChat({ ...scope, query }))!.page.locations.map(({ count }) => count);
    expect(await counts("target")).toEqual([1, 3]);
    expect(await counts("target target")).toEqual([1]);
  });

  it("parses a reply once for words that cross a line, not for every letter", async () => {
    const f = fixture();
    await chat(f, "a1", replies(50));
    const search = await f.open();
    await search.findInChat({ ...scope, query: "" });
    clock(0);
    const reads = vi.spyOn(f.database, "read");
    await search.findInChat({ ...scope, query: "one t" });
    expect(reads.mock.calls.length).toBeGreaterThanOrEqual(50);
    reads.mockClear();
    await search.findInChat({ ...scope, query: "one ta" });
    expect(reads.mock.calls.length).toBeLessThan(5);
  });

  it("lets the event loop run every few milliseconds, however many searches wait", async () => {
    const f = fixture();
    await chat(f, "a1", replies(200));
    const search = await f.open();
    await search.findInChat({ ...scope, query: "" });
    const now = clock(1);
    const finding = ["one t", "one ta", "one tar"].map((query) =>
      search.findInChat({ ...scope, query }),
    );
    const settled = watch(Promise.all(finding));
    await nextTurn();
    let longest = 0;
    while (!settled()) {
      const start = now();
      await nextTurn();
      longest = Math.max(longest, now() - start);
    }
    expect(longest).toBeGreaterThan(0);
    expect(longest).toBeLessThan(20);
    for (const found of await Promise.all(finding)) {
      expect(found!.page.locations).toHaveLength(200);
    }
  });

  it("answers from one state of the history when a rewind lands while it counts", async () => {
    const f = fixture();
    await chat(f, "a1", [...replies(100), ...prompts(100, "one\ntarget")]);
    const search = await f.open();
    await search.findInChat({ ...scope, query: "" });
    clock(1);
    const finding = search.findInChat({ ...scope, query: "one target" });
    const settled = watch(finding);
    // Far enough that some of the messages the rewind takes out are counted.
    for (let turn = 0; turn < 15; turn += 1) await nextTurn();
    await rewind(f, "m11");
    expect(settled()).toBe(false);
    const head = (await f.timeline.describe(scope))!;
    expect(await finding).toEqual({
      head: { epoch: head.epoch, retirementCount: head.retirementCount },
      page: await wholeTimeline(f, "one target", false),
    });
  });

  it("finishes in a chat that is written to all the time", async () => {
    const f = fixture();
    await chat(f, "a1", replies(100));
    const search = await f.open();
    await search.findInChat({ ...scope, query: "" });
    clock(1);
    const finding = search.findInChat({ ...scope, query: "one target" });
    const settled = watch(finding);
    let written = 0;
    for (; !settled() && written < 200; written += 1) {
      await f.timeline.append(scope, [entry({ type: "assistant_message", text: " more" })]);
      await nextTurn();
    }
    expect(written).toBeGreaterThan(5);
    expect(written).toBeLessThan(200);
    expect((await finding)!.page.locations).toHaveLength(100);
  });

  it("finishes in two chats searched at the same time", async () => {
    const f = fixture();
    await chat(f, "a1", replies(100));
    await chat(f, "a2", replies(60));
    const search = await f.open();
    const find = (agentId: string, query: string) => search.findInChat({ agentId, query });
    await Promise.all([find("a1", ""), find("a2", "")]);
    clock(1);
    const [first, second] = await Promise.all([find("a1", "one target"), find("a2", "one target")]);
    expect(first!.page.locations).toHaveLength(100);
    expect(second!.page.locations).toHaveLength(60);
  });

  it("says so when the timeline has no history of the chat", async () => {
    const search = await fixture().open();
    expect(await search.findInChat({ agentId: "unknown", query: "x" })).toBeNull();
  });

  function prompts(count: number, text: string): TimelineEntry[] {
    return Array.from({ length: count }, (_, index) =>
      entry({ type: "user_message", text, messageId: `m${index + 1}` }),
    );
  }

  /** Replies with "one target" over a line break, in one block. */
  function replies(count: number): TimelineEntry[] {
    return Array.from({ length: count }, (_, index) =>
      entry({ type: "assistant_message", text: "one\ntarget\n\nend", messageId: `r${index + 1}` }),
    );
  }

  /** Time that passes only when it is read, `step` ms each time, so slices do not depend on speed. */
  function clock(step: number): () => number {
    let time = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => (time += step));
    onTestFinished(() => now.mockRestore());
    return () => time;
  }

  function watch(promise: Promise<unknown>): () => boolean {
    let settled = false;
    const settle = () => {
      settled = true;
    };
    promise.then(settle, settle);
    return () => settled;
  }

  async function rewind(f: Fixture, messageId: string): Promise<void> {
    const intent = await f.timeline.beginRewind(scope, messageId);
    await f.timeline.recordRewindCut(scope, intent.id, { kind: "at_target" });
    await f.timeline.completeRewind(scope, intent.id);
  }

  function interruption(kind: string, serial: number): AgentTimelineItem {
    if (kind === "reasoning") return { type: "reasoning", text: "one target" };
    if (kind === "notification") {
      return { type: "notification", level: "info", message: "one target" };
    }
    return {
      type: "tool_call",
      callId: `c${serial}`,
      name: "shell",
      status: "completed",
      error: null,
      detail: { type: "plain_text", label: "one target" },
    };
  }

  async function switchProvider(f: Fixture, messageId: string): Promise<void> {
    const context = { includedItems: 0, truncated: false, charCount: 0, budgetChars: 1 };
    const intent = await f.timeline.beginProviderSwitch(scope, {
      messageId,
      fromProvider: "claude",
      fromPersistence: null,
      fromModel: null,
      toProvider: "codex",
      toConfig: {},
      targetPersistence: null,
      context,
    });
    await f.timeline.commitProviderSwitch(scope, intent.id, {
      markerEntry: {
        item: {
          type: "provider_switch",
          fromProvider: "claude",
          toProvider: "codex",
          fromModel: null,
          toModel: null,
          fromSessionId: null,
          toSessionId: null,
          context,
        },
      },
    });
    await f.timeline.completeProviderSwitch(scope, intent.id);
  }
});

describe("MessageSearch copies", () => {
  async function hosts() {
    const omen = fixture();
    const omenSearch = await omen.open();
    const link: CopyLink = {
      sourceServerId: "mac",
      target: () => omenSearch,
      puts: [],
    };
    const mac = fixture(link);
    return { omen, omenSearch, mac, link };
  }

  async function ids(
    search: MessageSearch,
    query: string,
    extra: Partial<Parameters<MessageSearch["search"]>[0]> = {},
  ): Promise<string[]> {
    const page = await search.search({ requestId: "r", query, ...extra });
    return page.results.map((result) => result.agentId).sort();
  }

  it("finds a sleeping host's chats in the copy it pushed, never among the target's own", async () => {
    const { omen, omenSearch, mac } = await hosts();
    await chat(omen, "o1", [
      entry({
        type: "user_message",
        text: "libredesk on the omen",
        messageId: "m1",
      }),
    ]);
    await chat(mac, "m1", [
      entry({
        type: "user_message",
        text: "open the libredesk ticket",
        messageId: "m2",
      }),
    ]);
    await chat(mac, "m2", [entry({ type: "assistant_message", text: "libredesk is archived" })]);
    await chat(mac, "secret", [
      entry({
        type: "user_message",
        text: "libredesk internal",
        messageId: "m3",
      }),
    ]);
    mac.records.set("m2", record("m2", { archivedAt: TIMESTAMP }));
    mac.records.set("secret", record("secret", { internal: true }));
    const macSearch = await mac.open();
    expect(await ids(macSearch, "desk")).toEqual(["m1", "m2"]);
    await macSearch.pushCopy();

    expect(await ids(omenSearch, "desk", { sourceServerId: "mac" })).toEqual(["m1", "m2"]);
    expect(await ids(omenSearch, "desk")).toEqual(["o1"]);
    expect(
      await ids(omenSearch, "desk", {
        sourceServerId: "mac",
        filter: { archived: "hide" },
      }),
    ).toEqual(["m1"]);
    const page = await omenSearch.search({
      requestId: "r",
      query: "ticket",
      sourceServerId: "mac",
    });
    expect(page.results[0]).toMatchObject({ agentId: "m1", title: "Chat m1" });
    expect(marked(page.results[0].hit.snippet, page.results[0].hit.ranges)).toEqual(["ticket"]);
  });

  it("sends only what changed, starts over on a replaced history, and drops deleted chats", async () => {
    const { omenSearch, mac, link } = await hosts();
    await chat(mac, "m1", [
      entry({ type: "user_message", text: "first question", messageId: "m1" }),
      entry({ type: "assistant_message", text: "first answer" }),
    ]);
    const macSearch = await mac.open();
    await ids(macSearch, "first");
    await macSearch.pushCopy();
    const sentMessages = () =>
      link.puts.flatMap((put) => put.histories ?? []).flatMap((history) => history.messages);
    expect(sentMessages()).toHaveLength(2);

    link.puts.length = 0;
    await macSearch.pushCopy();
    expect(link.puts).toEqual([]);

    await mac.timeline.append({ agentId: "m1" }, [
      entry({ type: "user_message", text: "second question", messageId: "m4" }),
    ]);
    await ids(macSearch, "second");
    await macSearch.pushCopy();
    expect(sentMessages().map((message) => message.text)).toEqual(["second question"]);
    expect(await ids(omenSearch, "question", { sourceServerId: "mac" })).toEqual(["m1"]);

    await mac.timeline.create(
      { agentId: "m1" },
      { entries: [entry({ type: "assistant_message", text: "fresh start" })] },
    );
    await ids(macSearch, "fresh");
    await macSearch.pushCopy();
    expect(await ids(omenSearch, "question", { sourceServerId: "mac" })).toEqual([]);
    expect(await ids(omenSearch, "fresh", { sourceServerId: "mac" })).toEqual(["m1"]);

    await mac.timeline.delete({ agentId: "m1" });
    mac.records.delete("m1");
    await ids(macSearch, "fresh");
    await macSearch.pushCopy();
    expect(await ids(omenSearch, "fresh", { sourceServerId: "mac" })).toEqual([]);
    expect(omenSearch.copyState("mac")).toMatchObject({
      scopes: [],
      chatHashes: {},
    });
  });
});
