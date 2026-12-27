import {
  constants,
  performance,
  PerformanceObserver,
  type PerformanceEntry,
} from "node:perf_hooks";
import type { Logger } from "pino";

/**
 * Says what held the main thread when it stopped, in one `event_loop_stopped` log line per stop
 * and none otherwise. docs/event-loop-stops.md says how to read it.
 */

const BEAT_MS = 50;
const STOP_MS = 200;
/** GC entries reach the observer some turns after the stop. */
const GC_ENTRIES_WAIT_MS = 250;
/** Outside Linux the clock also runs while the machine sleeps, so a longer stop may be a sleep. */
const MAYBE_SLEPT_MS = process.platform === "linux" ? Infinity : 10_000;
const DETAIL_CHARS = 160;

/** Synchronous work that can grow with the data. A kind may run inside another. */
export type WorkKind = "database" | "request" | "send" | "providerOutput" | "agentEvent" | "git";

interface WorkTotal {
  count: number;
  ms: number;
  slowestMs: number;
  slowest: string;
}

interface Usage {
  at: number;
  cpuMs: number | null;
  majorFaults: number;
  preempted: number;
}

/** Work since the last beat. */
const totals = new Map<WorkKind, WorkTotal>();

/** Counts work that ran without a break since `startedAt`, a `performance.now()` value. */
export function noteWork(kind: WorkKind, startedAt: number, detail: string): void {
  const ms = performance.now() - startedAt;
  let total = totals.get(kind);
  if (!total) {
    total = { count: 0, ms: 0, slowestMs: 0, slowest: "" };
    totals.set(kind, total);
  }
  total.count++;
  total.ms += ms;
  if (ms > total.slowestMs) {
    total.slowestMs = ms;
    total.slowest = detail;
  }
}

function resetTotals(): void {
  for (const total of totals.values()) {
    total.count = 0;
    total.ms = 0;
    total.slowestMs = 0;
    total.slowest = "";
  }
}

function describeTotals() {
  return Object.fromEntries(
    Array.from(totals)
      .filter(([, total]) => total.ms >= 1)
      .map(([kind, total]) => [
        kind,
        {
          count: total.count,
          ms: Math.round(total.ms),
          slowestMs: Math.round(total.slowestMs),
          slowest: total.slowest.slice(0, DETAIL_CHARS),
        },
      ]),
  );
}

// Node 22.19 and later; the repository's older declarations omit it.
const threadCpuUsage: (() => NodeJS.CpuUsage) | undefined = Reflect.get(process, "threadCpuUsage");

function readUsage(): Usage {
  const cpu = threadCpuUsage?.call(process);
  const { majorPageFault, involuntaryContextSwitches } = process.resourceUsage();
  return {
    at: performance.now(),
    cpuMs: cpu ? (cpu.user + cpu.system) / 1000 : null,
    majorFaults: majorPageFault,
    preempted: involuntaryContextSwitches,
  };
}

export function startStopRecorder(
  logger: Logger,
  { stopMs = STOP_MS }: { stopMs?: number } = {},
): () => void {
  let last = readUsage();
  /** The beats before the stops whose report still waits for GC entries, oldest first. */
  const reporting: Usage[] = [];
  let gcs: { start: number; ms: number; major: boolean }[] = [];
  const observer = new PerformanceObserver((list) => {
    const entries: (PerformanceEntry & { detail?: { kind?: number } })[] = list.getEntries();
    for (const entry of entries) {
      const major = entry.detail?.kind === constants.NODE_PERFORMANCE_GC_MAJOR;
      gcs.push({ start: entry.startTime, ms: entry.duration, major });
    }
    const since = (reporting[0] ?? last).at;
    gcs = gcs.filter((gc) => gc.start + gc.ms > since);
  });
  observer.observe({ entryTypes: ["gc"] });

  const report = (before: Usage, after: Usage, ms: number, work: object) => {
    reporting.shift();
    const during = gcs.filter((gc) => gc.start < after.at && gc.start + gc.ms > before.at);
    const sum = (list: typeof gcs) => Math.round(list.reduce((total, gc) => total + gc.ms, 0));
    logger.warn(
      {
        stopMs: Math.round(ms),
        cpuMs:
          before.cpuMs === null || after.cpuMs === null
            ? null
            : Math.round(after.cpuMs - before.cpuMs),
        gcMs: sum(during),
        majorGcMs: sum(during.filter((gc) => gc.major)),
        majorFaults: after.majorFaults - before.majorFaults,
        preempted: after.preempted - before.preempted,
        ...(maybeSlept(before, after, ms) ? { maybeSlept: true } : {}),
        work,
      },
      "event_loop_stopped",
    );
  };

  resetTotals();
  const beat = setInterval(() => {
    const before = last;
    last = readUsage();
    const ms = last.at - before.at - BEAT_MS;
    if (ms >= stopMs) {
      reporting.push(before);
      setTimeout(report, GC_ENTRIES_WAIT_MS, before, last, ms, describeTotals()).unref();
    }
    resetTotals();
  }, BEAT_MS);
  beat.unref();
  return () => {
    clearInterval(beat);
    observer.disconnect();
  };
}

function maybeSlept(before: Usage, after: Usage, ms: number): boolean {
  if (ms < MAYBE_SLEPT_MS) return false;
  return before.cpuMs === null || after.cpuMs === null || after.cpuMs - before.cpuMs < ms / 10;
}
