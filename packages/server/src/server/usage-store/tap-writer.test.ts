import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { UsageTapCount } from "@getpaseo/protocol/usage-store/schemas";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";
import { UsageTapWriter } from "./tap-writer.js";

// The `taps` table as agent-home's collector creates it (docs/usage-page.md).
const TAPS_TABLE = `CREATE TABLE taps (
  hour TEXT NOT NULL, event TEXT NOT NULL, platform TEXT NOT NULL, form TEXT NOT NULL,
  count INTEGER NOT NULL, PRIMARY KEY (hour, event, platform, form))`;

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 20, 9, 41);
const THIS_HOUR = Date.UTC(2026, 11, 20, 9);

let dir: string;
let file: string;
let writer: UsageTapWriter | null = null;

beforeEach(() => {
  dir = createTempDirSync("usage-taps-", { cleanup: "manual" });
  file = join(dir, "usage.db");
});

afterEach(async () => {
  await writer?.close();
  writer = null;
  removeTempDirSync(dir);
});

function createStore(schema = TAPS_TABLE): void {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(schema);
  db.close();
}

function rows(): unknown[] {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db
      .prepare("SELECT hour, event, platform, form, count FROM taps ORDER BY hour, event, form")
      .all();
  } finally {
    db.close();
  }
}

function tap(event: UsageTapCount["event"], count: number, extra: Partial<UsageTapCount> = {}) {
  return { hourMs: THIS_HOUR, event, platform: "android", form: "phone", count, ...extra } as const;
}

function newWriter(retryMs?: number): UsageTapWriter {
  writer = new UsageTapWriter(file, { now: () => NOW, retryMs });
  return writer;
}

describe("UsageTapWriter", () => {
  test("adds each batch to one row per hour, name, platform and form", async () => {
    createStore();
    const taps = newWriter();
    expect(await taps.record([tap("send", 2), tap("screen_chat", 1)])).toBe(3);
    expect(
      await taps.record([
        tap("send", 3),
        tap("send", 1, { platform: "ios", form: "tablet" }),
        tap("chat_opened", 1, { hourMs: THIS_HOUR - HOUR }),
      ]),
    ).toBe(5);
    expect(rows()).toEqual([
      {
        hour: "2026-12-20T08:00Z",
        event: "chat_opened",
        platform: "android",
        form: "phone",
        count: 1,
      },
      {
        hour: "2026-12-20T09:00Z",
        event: "screen_chat",
        platform: "android",
        form: "phone",
        count: 1,
      },
      { hour: "2026-12-20T09:00Z", event: "send", platform: "android", form: "phone", count: 5 },
      { hour: "2026-12-20T09:00Z", event: "send", platform: "ios", form: "tablet", count: 1 },
    ]);
  });

  test("a host without the store drops taps and never creates the file", async () => {
    expect(await newWriter().record([tap("send", 1)])).toBe(0);
    expect(existsSync(file)).toBe(false);
  });

  test("a store the collector has not given a taps table yet drops taps", async () => {
    createStore("CREATE TABLE spend (hour TEXT)");
    expect(await newWriter().record([tap("send", 1)])).toBe(0);
    const db = new DatabaseSync(file, { readOnly: true });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    db.close();
    expect(tables.map((row) => row.name)).toEqual(["spend"]);
  });

  test("an hour from a clock days off is skipped", async () => {
    createStore();
    const taps = newWriter();
    expect(
      await taps.record([
        tap("send", 1, { hourMs: THIS_HOUR - 8 * 24 * HOUR }),
        tap("send", 1, { hourMs: THIS_HOUR + 2 * HOUR }),
        tap("send", 1),
      ]),
    ).toBe(1);
    expect(rows()).toHaveLength(1);
  });

  test("taps that find the collector writing wait and are written once it is done", async () => {
    createStore();
    const collector = new DatabaseSync(file);
    collector.exec("BEGIN IMMEDIATE");
    const taps = newWriter(20);
    expect(await taps.record([tap("send", 2)])).toBe(2);
    expect(await taps.record([tap("send", 1)])).toBe(1);
    collector.exec("COMMIT");
    collector.close();
    await expect
      .poll(rows, { timeout: 5_000 })
      .toEqual([
        { hour: "2026-12-20T09:00Z", event: "send", platform: "android", form: "phone", count: 3 },
      ]);
  });
  test("the daemon's thread keeps running while the store is busy", async () => {
    createStore();
    const collector = new DatabaseSync(file);
    collector.exec("BEGIN IMMEDIATE");
    let turned = false;
    setImmediate(() => (turned = true));
    await newWriter().record([tap("send", 1)]);
    expect(turned).toBe(true);
    collector.close();
  });

  test("batches recorded at once are each added", async () => {
    createStore();
    const taps = newWriter();
    const accepted = Promise.all([1, 2, 3].map((count) => taps.record([tap("send", count)])));
    await expect(accepted).resolves.toEqual([1, 2, 3]);
    expect(rows()).toMatchObject([{ event: "send", count: 6 }]);
  });

  test("closing waits for the write under way", async () => {
    createStore();
    const taps = newWriter();
    const recorded = taps.record([tap("send", 1)]);
    await taps.close();
    expect(rows()).toMatchObject([{ event: "send", count: 1 }]);
    await expect(recorded).resolves.toBe(1);
  });
});
