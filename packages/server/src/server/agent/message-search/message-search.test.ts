import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { DaemonDatabase } from "../../database/index.js";
import type { AgentTimelineItem } from "../agent-sdk-types.js";
import type { StoredAgentRecord } from "../agent-storage.js";
import { AgentTimeline, createStoredAgentTimeline, type TimelineEntry } from "../timeline/index.js";
import { openTestTimelineDatabase } from "../timeline/testing.js";
import { MessageSearch, type MessageSearchDeps } from "./index.js";

const TIMESTAMP = "2026-12-01T10:00:00.000Z";
const homes: string[] = [];
const searches: MessageSearch[] = [];

afterEach(async () => {
  for (const search of searches.splice(0)) await search.close();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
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

function fixture(): Fixture {
  const home = mkdtempSync(path.join(tmpdir(), "paseo-message-search-"));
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
    } as unknown as MessageSearchDeps["agentStorage"],
    listWorkspaces: async () => [],
    listProjects: async () => [],
    backfillEnabled: () => false,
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
      entry({ type: "user_message", text: "Where is the ticket?", messageId: "m1" }),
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
      entry({ type: "user_message", text: "Đường đến Hà Nội rất xa", messageId: "m1" }),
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
      entry({ type: "user_message", text: "go build the app", messageId: "m1" }),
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
      entry({ type: "user_message", text: "deploy the libredesk server", messageId: "m1" }),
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
