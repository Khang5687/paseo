import path from "node:path";
import { monitorEventLoopDelay, performance, PerformanceObserver } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { createTestLogger } from "../test-utils/test-logger.js";
import { openDaemonDatabase, type ReadSql } from "./database/index.js";
import { SqliteDaemonDatabase } from "./database/internal/daemon-database.js";
import { noteWork, startStopRecorder, type StopRecorder } from "./stop-recorder.js";

interface StopLine {
  msg: string;
  stopMs: number;
  upTo?: boolean;
  maybeSlept?: boolean;
  cpuMs: number;
  gcMs: number;
  majorGcMs: number;
  work: Record<string, { count: number; ms: number; slowestMs: number; slowest: string }>;
}

const recorders: StopRecorder[] = [];
afterEach(() => {
  for (const recorder of recorders.splice(0)) recorder.stop();
});

function record(options?: { stopMs: number }): StopLine[] {
  const lines: StopLine[] = [];
  const logger = pino({}, { write: (line: string) => lines.push(JSON.parse(line)) });
  recorders.push(startStopRecorder(logger, options));
  return lines;
}

/** Waits until the recorder has gone idle, as the daemon's does at a quiet metrics line. */
async function becomeIdle(recorder: StopRecorder): Promise<void> {
  const isIdle = async () => {
    recorder.takeDelay();
    await sleep(300);
    // The monitor is off now, so it has no samples.
    expect(recorder.takeDelay().p50Ms).toBe(0);
  };
  await vi.waitFor(isIdle, { timeout: 4_000, interval: 300 });
}

/** Runs until the thread has used `ms` of CPU, so a busy machine only makes it longer. */
function burnCpu(ms: number): void {
  const start = process.cpuUsage();
  for (let used = 0; used < ms * 1000; ) {
    const { user, system } = process.cpuUsage(start);
    used = user + system;
  }
}

function holdFor(ms: number, step: () => void): void {
  const start = performance.now();
  while (performance.now() - start < ms) step();
}

/** The line of a stop caused by `block`, started right after a beat. */
async function stopLine(lines: StopLine[], block: () => void): Promise<StopLine> {
  await sleep(60);
  lines.length = 0;
  block();
  return vi.waitFor(() => lines.at(0) ?? expect.fail("no stop was recorded"), { timeout: 5_000 });
}

describe("the stop recorder", () => {
  it("names the work that held the thread, and forgets work from before", async () => {
    const lines = record();
    noteWork("git", performance.now() - 40, "earlier");
    const line = await stopLine(lines, () => {
      for (const [ms, name] of [
        [50, "short"],
        [300, "long"],
      ] as const) {
        const start = performance.now();
        burnCpu(ms);
        noteWork("request", start, name);
      }
    });
    expect(line.msg).toBe("event_loop_stopped");
    expect(line.stopMs).toBeGreaterThanOrEqual(250);
    expect(line.cpuMs).toBeGreaterThanOrEqual(250);
    expect(Object.keys(line.work)).toEqual(["request"]);
    expect(line.work.request).toMatchObject({ count: 2, slowest: "long" });
    expect(line.work.request!.ms).toBeGreaterThan(line.work.request!.slowestMs);
  });

  it("tells waiting from work, and says so when nothing it knows ran", async () => {
    const line = await stopLine(record(), () => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
    });
    expect(line.stopMs).toBeGreaterThanOrEqual(300);
    expect(line.cpuMs).toBeLessThan(line.stopMs / 2);
    expect(line.work).toEqual({});
  });

  it("counts garbage collection inside the stop", async () => {
    setFlagsFromString("--expose-gc");
    const collect: () => void = runInNewContext("gc");
    const line = await stopLine(record(), () => holdFor(400, collect));
    expect(line.majorGcMs).toBeGreaterThan(50);
    expect(line.gcMs).toBeGreaterThanOrEqual(line.majorGcMs);
  });

  it("counts every collection of a stop that had very many", async () => {
    setFlagsFromString("--expose-gc");
    const collect: (options: { type: "minor" }) => void = runInNewContext("gc");
    const lines = record();
    await sleep(60);
    const durations: number[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) durations.push(entry.duration);
    });
    const collectMinor = () => collect({ type: "minor" });
    const line = await stopLine(lines, () => {
      observer.observe({ entryTypes: ["gc"] });
      holdFor(400, collectMinor);
    });
    observer.disconnect();
    expect(durations.length).toBeGreaterThan(64);
    const ms = durations.reduce((total, duration) => total + duration, 0);
    expect(line.gcMs).toBeGreaterThanOrEqual(Math.floor(ms * 0.9));
  });

  it("names a slow query without its values", async () => {
    const database = openDaemonDatabase({
      path: ":memory:",
      modules: [],
      logger: createTestLogger(),
    });
    const query =
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) SELECT max(i) FROM n";
    const read = () => database.read((sql) => sql.get(query, 7_654_321));
    const line = await stopLine(record(), () => holdFor(300, read));
    database.close();
    expect(line.work.database!.slowest).toBe(query);
    expect(JSON.stringify(line)).not.toContain("7654321");
  });

  it("names the slow statement of a transaction, not the last one", async () => {
    const database = openDaemonDatabase({
      path: ":memory:",
      modules: [],
      logger: createTestLogger(),
    });
    const read = (sql: ReadSql) => {
      sql.get("SELECT 0 AS first");
      for (const _ of sql.iterate("SELECT 1 AS slow")) burnCpu(300);
      sql.get("SELECT 2 AS last");
    };
    const lines = record();
    const line = await stopLine(lines, () => database.read(read));
    const compute = () => burnCpu(300);
    const early = await stopLine(lines, () => database.read(compute));
    database.close();
    expect(line.work.database).toMatchObject({ count: 1, slowest: "SELECT 1 AS slow" });
    expect(early.work.database).toMatchObject({ slowest: "before the first statement" });
  });

  it("names a slow commit after the last statement before it", async () => {
    const connection = new DatabaseSync(":memory:");
    const exec = connection.exec.bind(connection);
    connection.exec = (sql) => {
      if (sql === "COMMIT") burnCpu(300);
      exec(sql);
    };
    const database = new SqliteDaemonDatabase(connection, createTestLogger());
    const write = () =>
      database.write((sql) => {
        sql.exec("CREATE TABLE first (a)");
        sql.run("INSERT INTO first VALUES (?)", 7_654_321);
      });
    const line = await stopLine(record(), write);
    database.close();
    expect(line.work.database).toMatchObject({
      count: 1,
      slowest: "COMMIT of INSERT INTO first VALUES (?)",
    });
  });

  it("names a wait for a lock that ends in an error", async () => {
    const directory = createTempDirSync("paseo-stop-recorder-");
    const file = path.join(directory, "locked.db");
    const holder = new DatabaseSync(file);
    const waiter = new DatabaseSync(file, { timeout: 400 });
    const database = new SqliteDaemonDatabase(waiter, createTestLogger());
    holder.exec("BEGIN IMMEDIATE");
    const write = () => database.write((sql) => sql.exec("SELECT 1"));
    const line = await stopLine(record(), () => expect(write).toThrow("database is locked"));
    holder.close();
    expect(database.read((sql) => sql.get("SELECT 1 AS one"))).toEqual({ one: 1 });
    waiter.close();
    removeTempDirSync(directory);
    expect(line.work.database).toMatchObject({ count: 1, slowest: "BEGIN IMMEDIATE" });
  });

  it("catches the first stop after an idle spell, between two slow beats", async () => {
    const lines = record();
    await becomeIdle(recorders[0]!);
    const line = await stopLine(lines, () => {
      const start = performance.now();
      burnCpu(300);
      noteWork("request", start, "first");
    });
    expect(line).toMatchObject({ upTo: true, work: { request: { count: 1, slowest: "first" } } });
    expect(line.stopMs).toBeGreaterThanOrEqual(line.work.request!.ms);
    expect(line.maybeSlept).toBeUndefined();
  });

  it("says that several short jobs of an idle second are a sum, not one stop", async () => {
    const lines = record();
    const recorder = recorders[0]!;
    // The idle beat can fall between the jobs and split them; then the next try starts over.
    const addUp = async () => {
      await becomeIdle(recorder);
      lines.length = 0;
      for (let job = 0; job < 5; job++) {
        burnCpu(60);
        await sleep(5);
      }
      await sleep(1_300);
      expect(lines.at(0)?.upTo).toBe(true);
    };
    await vi.waitFor(addUp, { timeout: 12_000 });
    expect(recorder.takeDelay()).toMatchObject({ maxUpTo: true });
    burnCpu(100);
    await sleep(60);
    expect(recorder.takeDelay()).not.toHaveProperty("maxUpTo");
  }, 15_000);

  it("measures a stop that starts the moment it wakes", async () => {
    const lines = record();
    const recorder = recorders[0]!;
    await becomeIdle(recorder);
    lines.length = 0;
    // The monitor has no sample yet when this stop begins, so it cannot measure it.
    const plain = globalThis.setInterval;
    vi.spyOn(globalThis, "setInterval").mockImplementationOnce((...args) => {
      setImmediate(burnCpu, 300);
      return plain(...args);
    });
    burnCpu(100);
    const stop = await vi.waitFor(() => lines.at(0) ?? expect.fail("no stop was recorded"), 5_000);
    expect(stop.upTo).toBeUndefined();
    expect(recorder.takeDelay().maxMs).toBeGreaterThan(200);
    vi.restoreAllMocks();
  });

  it("measures the same longest delay as a monitor that never rests", async () => {
    const lines = record();
    const recorder = recorders[0]!;
    const reference = monitorEventLoopDelay({ resolution: 10 });
    reference.enable();
    const expectSameMax = () => {
      const referenceMs = reference.max / 1e6;
      reference.reset();
      expect(Math.abs(recorder.takeDelay().maxMs - referenceMs)).toBeLessThan(30);
      return referenceMs;
    };
    await becomeIdle(recorder);
    reference.reset();
    await stopLine(lines, () => burnCpu(300));
    expect(expectSameMax()).toBeGreaterThan(250);
    // Awake again: neither the idle spell nor the stop before may show up here.
    const awake = await stopLine(lines, () => burnCpu(400));
    expect(awake.upTo).toBeUndefined();
    expect(expectSameMax()).toBeGreaterThan(350);
    reference.disable();
  });

  it("writes nothing for a shorter stop", async () => {
    const lines = record({ stopMs: 60_000 });
    await sleep(60);
    burnCpu(300);
    await sleep(400);
    expect(lines).toEqual([]);
  });
});
