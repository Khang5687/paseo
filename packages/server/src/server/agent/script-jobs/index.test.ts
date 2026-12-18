import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import type { DaemonBackgroundWorkInput } from "../background-work/index.js";
import {
  createScriptJobs,
  DEAD_PROCESS_SUMMARY,
  estimateDurationMs,
  type ScriptJobEndedEvent,
} from "./index.js";

const MINUTE = 60_000;

describe("estimateDurationMs", () => {
  it("has no estimate without an earlier ok run", () => {
    expect(estimateDurationMs([])).toBeUndefined();
  });

  it("takes the median of the last five ok runs", () => {
    // The oldest run (500) is past the window; one slow outlier (300) does not move the median.
    expect(estimateDurationMs([500, 80, 300, 84, 82, 86].map((m) => m * MINUTE))).toBe(84 * MINUTE);
  });

  it("averages the middle two of an even count", () => {
    expect(estimateDurationMs([10 * MINUTE, 20 * MINUTE])).toBe(15 * MINUTE);
  });
});

describe("script jobs", () => {
  let home: string;
  let clock: number;
  let alive: Set<number>;
  let items: Map<string, DaemonBackgroundWorkInput>;
  let ended: ScriptJobEndedEvent[];

  beforeEach(() => {
    home = createTempDirSync("paseo-script-jobs-", { cleanup: "manual" });
    clock = Date.parse("2026-12-01T10:00:00.000Z");
    alive = new Set([4242]);
    items = new Map();
    ended = [];
  });

  afterEach(() => {
    removeTempDirSync(home);
  });

  function makeJobs() {
    return createScriptJobs({
      paseoHome: home,
      logger: pino({ enabled: false }),
      backgroundWork: {
        setDaemonBackgroundWork: (input) => items.set(input.id, input),
        removeDaemonBackgroundWork: (key) => items.delete(key.id),
      },
      agentExists: async (agentId) => agentId === "agent-1",
      onEnded: (event) => ended.push(event),
      now: () => clock,
      isAlive: (pid) => alive.has(pid),
      pollMs: 60 * MINUTE,
    });
  }

  it("shows a running job with its log tail, then the next run gets the time estimate", async () => {
    const log = join(home, "build.log");
    writeFileSync(log, "\u001b[32mmerging #248\u001b[0m\nbuilding desktop\n");
    const jobs = makeJobs();

    const first = await jobs.startJob({
      agentId: "agent-1",
      name: "Fork build",
      logPath: log,
    });
    expect(first.estimateMs).toBeUndefined();
    const running = items.get(first.jobId);
    expect(running).toMatchObject({
      agentId: "agent-1",
      kind: "script-job",
      description: "Fork build",
      countsAsRunning: true,
      canStop: false,
      outputTail: ["merging #248", "building desktop"],
      job: { logPath: log, status: "running" },
    });

    clock += 84 * MINUTE;
    expect(
      await jobs.endJob({
        jobId: first.jobId,
        status: "ok",
        summary: "build OK",
      }),
    ).toBe(true);
    expect(items.get(first.jobId)).toMatchObject({
      countsAsRunning: false,
      job: {
        status: "ok",
        summary: "build OK",
        endedAt: new Date(clock).toISOString(),
      },
    });
    expect(ended).toEqual([
      {
        agentId: "agent-1",
        jobId: first.jobId,
        name: "Fork build",
        status: "ok",
        durationMs: 84 * MINUTE,
        summary: "build OK",
      },
    ]);
    // A second end is refused: the job is no longer running.
    expect(await jobs.endJob({ jobId: first.jobId, status: "failed" })).toBe(false);

    const second = await jobs.startJob({
      agentId: "agent-1",
      name: "Fork build",
      logPath: log,
    });
    expect(second.estimateMs).toBe(84 * MINUTE);
    expect(items.get(second.jobId)?.job?.estimateMs).toBe(84 * MINUTE);
    await jobs.close();
  });

  it("fails a job whose process is gone without reporting its end", async () => {
    const jobs = makeJobs();
    const { jobId } = await jobs.startJob({
      agentId: "agent-1",
      name: "Fork build",
      logPath: join(home, "missing.log"),
      pid: 4242,
    });

    await jobs.poll();
    expect(items.get(jobId)?.job?.status).toBe("running");

    alive.delete(4242);
    clock += 3 * MINUTE;
    await jobs.poll();
    expect(items.get(jobId)).toMatchObject({
      countsAsRunning: false,
      job: { status: "failed", summary: DEAD_PROCESS_SUMMARY },
    });
    expect(ended.map((event) => event.status)).toEqual(["failed"]);
    // A failed run does not feed the estimate.
    const next = await jobs.startJob({
      agentId: "agent-1",
      name: "Fork build",
      logPath: "/x.log",
    });
    expect(next.estimateMs).toBeUndefined();
    await jobs.close();
  });

  it("brings a running job back after a daemon restart, and fails it when its process died", async () => {
    const first = makeJobs();
    const { jobId } = await first.startJob({
      agentId: "agent-1",
      name: "Fork build",
      logPath: "/tmp/build.log",
      pid: 4242,
    });
    await first.close();
    expect(JSON.parse(readFileSync(join(home, "script-jobs.json"), "utf8")).running).toHaveLength(
      1,
    );

    items.clear();
    alive.delete(4242);
    const restarted = makeJobs();
    await restarted.start();
    expect(items.get(jobId)?.job?.status).toBe("failed");
    expect(ended).toHaveLength(1);
    await restarted.close();
  });

  it("refuses a relative log path and an unknown agent", async () => {
    const jobs = makeJobs();
    await expect(
      jobs.startJob({
        agentId: "agent-1",
        name: "Fork build",
        logPath: "build.log",
      }),
    ).rejects.toThrow("absolute");
    await expect(
      jobs.startJob({
        agentId: "nobody",
        name: "Fork build",
        logPath: "/tmp/build.log",
      }),
    ).rejects.toThrow("Unknown agent");
    await jobs.close();
  });
});
