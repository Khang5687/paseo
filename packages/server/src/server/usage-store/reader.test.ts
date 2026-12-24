import { statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { UsageStoreReport } from "@getpaseo/protocol/usage-store/schemas";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";
import { UsageStoreReader, type UsageStoreRange } from "./reader.js";

// The usage store's tables as agent-home's collector writes them (docs/usage-page.md).
const SCHEMA = `
CREATE TABLE spend (
  hour TEXT NOT NULL, host TEXT NOT NULL, tool TEXT NOT NULL, project TEXT NOT NULL,
  agent TEXT NOT NULL, model TEXT NOT NULL, account TEXT NOT NULL,
  requests INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL,
  cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, cost_usd REAL NOT NULL,
  PRIMARY KEY (hour, host, tool, project, agent, model, account));
CREATE TABLE limits (
  at TEXT NOT NULL, provider TEXT NOT NULL, account TEXT NOT NULL, window TEXT NOT NULL,
  used_pct REAL NOT NULL, resets_at TEXT NOT NULL,
  PRIMARY KEY (at, provider, account, window));
CREATE TABLE runs (
  id TEXT PRIMARY KEY, host TEXT NOT NULL, started TEXT NOT NULL, ended TEXT NOT NULL,
  agent TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL, job TEXT NOT NULL,
  outcome TEXT NOT NULL, duration_s REAL NOT NULL);
CREATE TABLE waits (
  project TEXT NOT NULL, question TEXT NOT NULL, agent TEXT NOT NULL,
  asked TEXT NOT NULL, answered TEXT NOT NULL,
  PRIMARY KEY (project, question));
CREATE TABLE sources (
  source TEXT NOT NULL, host TEXT NOT NULL, newest TEXT NOT NULL, collected TEXT NOT NULL,
  rows INTEGER NOT NULL, PRIMARY KEY (source, host));
CREATE TABLE IF NOT EXISTS taps (
  hour TEXT NOT NULL, event TEXT NOT NULL, platform TEXT NOT NULL, form TEXT NOT NULL,
  count INTEGER NOT NULL, PRIMARY KEY (hour, event, platform, form));
`;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Friday 2026-12-11 in a UTC+7 device: local midnight is 17:00 UTC the day before.
const TODAY = Date.UTC(2026, 11, 10, 17);
const NOW = TODAY + 15 * HOUR;
const RANGE: UsageStoreRange = {
  todayStartMs: TODAY,
  weekStartMs: TODAY - 4 * DAY,
  monthStartMs: TODAY - 10 * DAY,
  dayStartsMs: Array.from({ length: 7 }, (_, i) => TODAY - (6 - i) * DAY),
  nowMs: NOW,
};

function hour(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 13)}:00Z`;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

let dir: string;
let file: string;

beforeEach(() => {
  dir = createTempDirSync("usage-store-", { cleanup: "manual" });
  file = join(dir, "usage.db");
});

afterEach(() => {
  removeTempDirSync(dir);
});

function writeStore(fill: (db: DatabaseSync) => void, schema = SCHEMA): void {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(schema);
  fill(db);
  db.close();
}

function addSpend(
  db: DatabaseSync,
  atMs: number,
  key: { tool?: string; project?: string; agent?: string; model?: string; account?: string },
  costUsd: number,
  tokens = 100,
): void {
  db.prepare(`INSERT INTO spend VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    hour(atMs),
    "omen",
    key.tool ?? "omp",
    key.project ?? "paseo",
    key.agent ?? "manager",
    key.model ?? "opus",
    key.account ?? "",
    1,
    tokens,
    0,
    0,
    0,
    costUsd,
  );
}

function addRun(
  db: DatabaseSync,
  id: string,
  startedMs: number,
  outcome: string,
  durationS: number,
) {
  db.prepare(`INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    id,
    "omen",
    iso(startedMs),
    iso(startedMs + durationS * 1000),
    "manager",
    "opus",
    "high",
    "build",
    outcome,
    durationS,
  );
}

function addTaps(
  db: DatabaseSync,
  atMs: number,
  event: string,
  count: number,
  form = "phone",
  platform = "android",
): void {
  db.prepare(`INSERT INTO taps VALUES (?,?,?,?,?)`).run(hour(atMs), event, platform, form, count);
}

async function read(range: UsageStoreRange = RANGE): Promise<UsageStoreReport> {
  const report = await new UsageStoreReader(file).report(range);
  if (!report) throw new Error("expected a report");
  return report;
}

describe("UsageStoreReader", () => {
  test("a missing file hides the page: no report and no error", async () => {
    const reader = new UsageStoreReader(file);
    await reader.watch(() => {});
    reader.close();
    expect(reader.available).toBe(false);
    expect(await reader.report(RANGE)).toBeNull();
  });

  test("the page shows once the collector writes the file", async () => {
    const reader = new UsageStoreReader(file);
    let changes = 0;
    await reader.watch(() => changes++, 10);
    writeStore(() => {});
    await expect.poll(() => reader.available, { timeout: 10_000 }).toBe(true);
    reader.close();
    expect(changes).toBe(1);
  });

  test("empty tables read as nothing spent, no runs and no waits", async () => {
    writeStore(() => {});
    const report = await read();
    expect(report.periods.all.total).toEqual({ costUsd: 0, requests: 0, tokens: 0 });
    expect(report.periods.today.project).toEqual([]);
    expect(report.limits).toEqual([]);
    expect(report.runs.days.map((day) => day.runs)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(report.runs.typicalRunS).toBeNull();
    expect(report.waits).toEqual({
      answeredMedianS: null,
      open: 0,
      oldestOpenS: null,
      longest: [],
    });
    expect(report.sources).toEqual([]);
  });

  test("what 1% of a limit buys comes from the last 14 days of limits, spend and runs", async () => {
    const thisHour = NOW;
    writeStore((db) => {
      const addLimit = (atMs: number, usedPct: number) =>
        db
          .prepare(`INSERT INTO limits VALUES (?,'omp-claude','one','week',?,?)`)
          .run(hour(atMs), usedPct, iso(NOW + DAY));
      addLimit(thisHour - 16 * DAY, 1);
      addLimit(thisHour - 15 * DAY, 9);
      addLimit(thisHour - 3 * HOUR, 20);
      addLimit(thisHour - HOUR, 24);
      const model = "anthropic/claude-opus-5-6";
      const account = "one";
      addSpend(db, thisHour - 3 * HOUR, { model, account, project: "a" }, 60);
      addSpend(db, thisHour - 3 * HOUR, { model, project: "a" }, 5);
      addSpend(db, thisHour - 2 * HOUR, { model, account, project: "b" }, 100);
      addSpend(db, thisHour - HOUR, { model, account }, 999);
      db.prepare(`INSERT INTO runs VALUES ('r','omen',?,?,'omp',?,'high','build','ok',3600)`).run(
        iso(thisHour - 3 * HOUR),
        iso(thisHour - 2 * HOUR),
        model,
      );
    });
    expect((await read()).limitValue).toEqual([
      {
        limit: "claude",
        steps: [],
        logins: [
          {
            account: "one",
            plan: "",
            steps: [
              {
                startMs: thisHour - 3 * HOUR,
                endMs: thisHour - HOUR,
                costUsd: 160,
                points: 4,
                leftPct: 76,
                agents: 0.5,
              },
            ],
          },
        ],
        unknownLogin: [{ hourMs: thisHour - 3 * HOUR, costUsd: 5 }],
      },
    ]);
  });

  test("a login's plan name comes from the limits table once it has the column", async () => {
    writeStore((db) => {
      db.exec("ALTER TABLE limits ADD COLUMN plan TEXT NOT NULL DEFAULT ''");
      db.prepare(`INSERT INTO limits VALUES (?,'omp-claude','one','week',20,?,'Max 5x')`).run(
        hour(NOW - HOUR),
        iso(NOW + DAY),
      );
    });
    expect((await read()).limitValue?.[0]?.logins).toEqual([
      { account: "one", plan: "Max 5x", steps: [] },
    ]);
  });

  test("a store without some tables reads the missing ones as empty", async () => {
    writeStore((db) => addSpend(db, TODAY + HOUR, {}, 2), SCHEMA.split(";").slice(0, 1).join(";"));
    const report = await read();
    expect(report.periods.today.total.costUsd).toBe(2);
    expect(report.runs.days).toHaveLength(7);
    expect(report.waits).toEqual({
      answeredMedianS: null,
      open: 0,
      oldestOpenS: null,
      longest: [],
    });
    expect(report.taps?.all).toEqual({ screens: [], hours: Array(24).fill(0) });
    expect(report.taps?.chatDays.map((day) => day.chats)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  test("taps: screens most opened first per period, every tap by local hour, chats per day", async () => {
    writeStore((db) => {
      // 01:00 local today (UTC+7) on a phone and a tablet: one row per form, summed.
      addTaps(db, TODAY + HOUR, "screen_chat", 3);
      addTaps(db, TODAY + HOUR, "screen_chat", 2, "tablet", "ios");
      addTaps(db, TODAY + HOUR, "send", 4);
      // 09:00 local yesterday.
      addTaps(db, TODAY - 15 * HOUR, "screen_settings", 1);
      addTaps(db, TODAY - 15 * HOUR, "chat_opened", 2);
      // 23:00 local, twenty days ago: only in All.
      addTaps(db, TODAY - 19 * DAY - HOUR, "screen_settings", 9);
      addTaps(db, TODAY + 2 * HOUR, "chat_opened", 5);
    });
    const { taps } = await read({ ...RANGE, timeZone: "Asia/Ho_Chi_Minh" });
    expect(taps?.today.screens).toEqual([{ event: "screen_chat", count: 5 }]);
    expect(taps?.week.screens).toEqual([
      { event: "screen_chat", count: 5 },
      { event: "screen_settings", count: 1 },
    ]);
    expect(taps?.all.screens).toEqual([
      { event: "screen_settings", count: 10 },
      { event: "screen_chat", count: 5 },
    ]);
    expect(taps?.today.hours[1]).toBe(9);
    expect(taps?.today.hours[2]).toBe(5);
    expect(taps?.today.hours.reduce((sum, count) => sum + count, 0)).toBe(14);
    expect(taps?.week.hours[9]).toBe(3);
    expect(taps?.all.hours[23]).toBe(9);
    expect(taps?.chatDays.map((day) => day.chats)).toEqual([0, 0, 0, 0, 0, 2, 5]);
  });

  test("taps: without a time zone, or with one it does not know, hours are UTC", async () => {
    writeStore((db) => addTaps(db, TODAY + HOUR, "screen_chat", 1));
    for (const timeZone of [undefined, "Not/AZone"]) {
      const { taps } = await read({ ...RANGE, timeZone });
      expect(taps?.today.hours[18]).toBe(1);
    }
  });

  test("each period sums the hours that start inside it", async () => {
    writeStore((db) => {
      addSpend(db, TODAY + 2 * HOUR, { project: "today" }, 1);
      // Hour rows start on the UTC hour; local midnight here is 17:00 UTC.
      addSpend(db, TODAY, { project: "midnight" }, 2);
      addSpend(db, TODAY - HOUR, { project: "yesterday" }, 4);
      addSpend(db, RANGE.weekStartMs, { project: "monday" }, 8);
      addSpend(db, RANGE.weekStartMs - HOUR, { project: "last-week" }, 16);
      addSpend(db, RANGE.monthStartMs - HOUR, { project: "last-month" }, 32);
    });
    const { periods } = await read();
    expect(periods.today.total.costUsd).toBe(3);
    expect(periods.week.total.costUsd).toBe(15);
    expect(periods.month.total.costUsd).toBe(31);
    expect(periods.all.total.costUsd).toBe(63);
  });

  test("a period that starts on a half hour leaves out the hour that began before it", async () => {
    writeStore((db) => {
      addSpend(db, TODAY, { project: "before" }, 1);
      addSpend(db, TODAY + HOUR, { project: "inside" }, 2);
    });
    const { periods } = await read({ ...RANGE, todayStartMs: TODAY + HOUR / 2 });
    expect(periods.today.project.map((row) => row.key)).toEqual(["inside"]);
  });

  test("a week that began last month still counts its days before the 1st", async () => {
    writeStore((db) => {
      addSpend(db, TODAY - 3 * DAY, { project: "late-last-month" }, 1);
      addSpend(db, TODAY + HOUR, { project: "today" }, 2);
    });
    const { periods } = await read({ ...RANGE, monthStartMs: TODAY - DAY });
    expect(periods.week.total.costUsd).toBe(3);
    expect(periods.month.project.map((row) => row.key)).toEqual(["today"]);
  });

  test("all time reads a long history and picks up rows the collector adds later", async () => {
    writeStore((db) => {
      addSpend(db, TODAY - 40 * DAY, {}, 5);
      addSpend(db, TODAY - 400 * DAY, { project: "last-year" }, 1);
    });
    const reader = new UsageStoreReader(file);
    expect((await reader.report(RANGE))!.periods.all.project).toMatchObject([
      { key: "paseo", costUsd: 5 },
      { key: "last-year", costUsd: 1 },
    ]);
    const db = new DatabaseSync(file);
    addSpend(db, TODAY - 50 * DAY, {}, 7);
    db.close();
    expect((await reader.report(RANGE))!.periods.all.total.costUsd).toBe(13);
  });

  test("splits each period by tool, project, agent, model and account, biggest cost first", async () => {
    writeStore((db) => {
      addSpend(db, TODAY + HOUR, { tool: "omp", project: "paseo", account: "Claude 1" }, 1, 10);
      addSpend(db, TODAY + HOUR, { tool: "codex", project: "fitup", account: "ChatGPT" }, 3, 20);
      addSpend(db, TODAY + 2 * HOUR, { tool: "omp", project: "fitup", account: "Claude 1" }, 1, 30);
    });
    const { today } = (await read()).periods;
    expect(today.total).toEqual({ costUsd: 5, requests: 3, tokens: 60 });
    expect(today.project).toEqual([
      { key: "fitup", costUsd: 4, requests: 2, tokens: 50 },
      { key: "paseo", costUsd: 1, requests: 1, tokens: 10 },
    ]);
    expect(today.tool.map((row) => [row.key, row.costUsd])).toEqual([
      ["codex", 3],
      ["omp", 2],
    ]);
    expect(today.account.map((row) => row.key)).toEqual(["ChatGPT", "Claude 1"]);
  });

  test("plan limits are each account's newest snapshot per window", async () => {
    writeStore((db) => {
      const insert = db.prepare(`INSERT INTO limits VALUES (?,?,?,?,?,?)`);
      insert.run(iso(NOW - 2 * HOUR), "claude", "Claude 1", "5h", 80, iso(NOW));
      insert.run(iso(NOW - HOUR), "claude", "Claude 1", "5h", 12, iso(NOW + 4 * HOUR));
      insert.run(iso(NOW - 2 * HOUR), "claude", "Claude 1", "week", 40, iso(NOW + DAY));
    });
    const { limits } = await read();
    expect(limits).toEqual([
      {
        provider: "claude",
        account: "Claude 1",
        window: "5h",
        usedPct: 12,
        resetsAt: iso(NOW + 4 * HOUR),
        at: iso(NOW - HOUR),
      },
      expect.objectContaining({ window: "week", usedPct: 40 }),
    ]);
  });

  test("runs count per local day; failed leaves out finished and cancelled runs", async () => {
    writeStore((db) => {
      addRun(db, "old", RANGE.dayStartsMs[0]! - HOUR, "fail", 10);
      addRun(db, "a", TODAY + HOUR, "ok", 60);
      addRun(db, "b", TODAY + 2 * HOUR, "fail", 120);
      addRun(db, "c", TODAY + 3 * HOUR, "fail", 600);
      addRun(db, "d", TODAY + 4 * HOUR, "cancelled", 30);
      addRun(db, "e", TODAY - HOUR, "ok", 90);
    });
    const { runs } = await read();
    expect(runs.days.map((day) => [day.runs, day.failed])).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
      [1, 0],
      [4, 2],
    ]);
    expect(runs.days[6]!.failedRuns.map((run) => [run.id, run.durationS])).toEqual([
      ["c", 600],
      ["b", 120],
    ]);
    expect(runs.typicalRunS).toBe(90);
  });

  test("answer time is the median whole wait of questions answered in the days shown; open ones count apart", async () => {
    const from = RANGE.dayStartsMs[0]!;
    writeStore((db) => {
      const insert = db.prepare(`INSERT INTO waits VALUES (?,?,?,?,?)`);
      // Answered before the window: left out.
      insert.run("paseo", "Q1", "", iso(from - 3 * HOUR), iso(from - HOUR));
      // Asked before the window, answered inside it: its whole 6 h counts.
      insert.run("paseo", "Q2", "", iso(from - 4 * HOUR), iso(from + 2 * HOUR));
      // Still open: waits until now, counted apart from the answer time.
      insert.run("fitup", "Q3", "agent-1", iso(NOW - 5 * HOUR), "");
      // Two questions open at the same time: each keeps its own length, nothing adds up.
      insert.run("fitup", "Q4", "", iso(TODAY), iso(TODAY + HOUR));
      insert.run("fitup", "Q5", "", iso(TODAY), iso(TODAY + HOUR / 3));
      insert.run("paseo", "Q6", "", iso(NOW - HOUR / 2), "");
    });
    const { waits } = await read();
    expect(waits.answeredMedianS).toBe(3600);
    expect(waits.open).toBe(2);
    expect(waits.oldestOpenS).toBe(5 * 3600);
    expect(waits.longest.map((wait) => [wait.question, wait.waitedS, wait.answered])).toEqual([
      ["Q2", 6 * 3600, iso(from + 2 * HOUR)],
      ["Q3", 5 * 3600, ""],
      ["Q4", 3600, iso(TODAY + HOUR)],
      ["Q6", 1800, ""],
      ["Q5", 1200, iso(TODAY + HOUR / 3)],
    ]);
  });

  test("with none open, the answer time stands alone", async () => {
    writeStore((db) => {
      const insert = db.prepare(`INSERT INTO waits VALUES (?,?,?,?,?)`);
      insert.run("paseo", "Q1", "", iso(TODAY), iso(TODAY + HOUR / 6));
      insert.run("paseo", "Q2", "", iso(TODAY + HOUR), iso(TODAY + HOUR + HOUR / 3));
    });
    const { waits } = await read();
    expect(waits).toMatchObject({ answeredMedianS: 15 * 60, open: 0, oldestOpenS: null });
    expect(waits.longest).toHaveLength(2);
  });

  test("reads without writing to the store", async () => {
    writeStore((db) => addSpend(db, TODAY + HOUR, {}, 1));
    const before = statSync(file).mtimeMs;
    await read();
    expect(statSync(file).mtimeMs).toBe(before);
  });
});
