import {
  constants,
  monitorEventLoopDelay,
  performance,
  PerformanceObserver,
  type PerformanceEntry,
} from "node:perf_hooks";
import type { Logger } from "pino";

/**
 * Says what held the main thread when it stopped, in one `event_loop_stopped` log line per stop
 * and none otherwise, and measures the event loop's delay. docs/event-loop-stops.md says how to
 * read both, and why they slow down while the daemon is idle.
 */

const BEAT_MS = 50;
const IDLE_BEAT_MS = 1_000;
/** Share of the time the loop may be busy before the recorder counts the daemon as idle... */
const IDLE_SHARE = 0.03;
/** ...and the busy time in one idle beat that ends it. */
const WAKE_MS = 50;
const STOP_MS = 200;
/** GC entries reach the observer some turns after the stop. */
const GC_ENTRIES_WAIT_MS = 250;
/** Outside Linux the clock also runs while the machine sleeps, so a longer stop may be a sleep. */
const MAYBE_SLEPT_MS = process.platform === "linux" ? Infinity : 10_000;
const DETAIL_CHARS = 160;

/** Synchronous work that can grow with the data. A kind may run inside another. */
export type WorkKind =
  | "database"
  | "request"
  | "send"
  | "providerOutput"
  | "agentEvent"
  | "git"
  | "fileChanges";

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

export interface LoopDelay {
  p50Ms: number;
  p99Ms: number;
  maxMs: number;
  /** `maxMs` is the busy time of one idle second, which can be several shorter delays. */
  maxUpTo?: boolean;
}

export interface StopRecorder {
  /** The loop's delay since the last call. Call it regularly: only here can the recorder go idle. */
  takeDelay(): LoopDelay;
  stop(): void;
}

/** How long the loop has run callbacks instead of waiting for events, since it started. */
const loopActiveMs = () => performance.eventLoopUtilization().active;

export function startStopRecorder(
  logger: Logger,
  { stopMs = STOP_MS }: { stopMs?: number } = {},
): StopRecorder {
  const monitor = monitorEventLoopDelay({ resolution: 10 });
  let idle = false;
  let last = readUsage();
  let lastActive = loopActiveMs();
  let taken = { at: last.at, active: lastActive };
  /** The busy time of the idle beat that ended the idle spell; the monitor was off then. */
  let idleMaxMs = 0;
  /** The longest stop the awake beats saw: the monitor misses one in its first 10 ms. */
  let awakeMaxMs = 0;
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

  const report = (before: Usage, after: Usage, ms: number, upTo: boolean, work: object) => {
    reporting.shift();
    const during = gcs.filter((gc) => gc.start < after.at && gc.start + gc.ms > before.at);
    const sum = (list: typeof gcs) => Math.round(list.reduce((total, gc) => total + gc.ms, 0));
    logger.warn(
      {
        stopMs: Math.round(ms),
        ...(upTo ? { upTo: true } : {}),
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
  const beat = () => {
    const before = last;
    const activeBefore = lastActive;
    last = readUsage();
    lastActive = loopActiveMs();
    // A late beat shows a stop only while the stop still runs when the beat is due. Between two
    // idle beats most stops are long over, so there the loop's busy time stands in for it.
    const activeMs = lastActive - activeBefore;
    const ms = idle ? activeMs : last.at - before.at - BEAT_MS;
    if (ms >= stopMs) {
      reporting.push(before);
      setTimeout(report, GC_ENTRIES_WAIT_MS, before, last, ms, idle, describeTotals()).unref();
    }
    resetTotals();
    if (!idle) awakeMaxMs = Math.max(awakeMaxMs, ms);
    if (idle && activeMs >= WAKE_MS) {
      idleMaxMs = activeMs;
      setIdle(false);
    }
  };
  let timer: NodeJS.Timeout;
  const setIdle = (next: boolean) => {
    idle = next;
    clearInterval(timer);
    timer = setInterval(beat, idle ? IDLE_BEAT_MS : BEAT_MS);
    timer.unref();
    if (idle) monitor.disable();
    else monitor.enable();
  };
  setIdle(false);

  const takeDelay = (): LoopDelay => {
    const round = (ms: number) => Math.round(ms * 10) / 10;
    const longestMs = Math.max(monitor.max / 1e6, awakeMaxMs);
    const delay: LoopDelay = {
      p50Ms: round(monitor.percentile(50) / 1e6),
      p99Ms: round(monitor.percentile(99) / 1e6),
      maxMs: round(Math.max(longestMs, idleMaxMs)),
      ...(idleMaxMs > longestMs ? { maxUpTo: true } : {}),
    };
    const now = { at: performance.now(), active: loopActiveMs() };
    const busyShare = (now.active - taken.active) / (now.at - taken.at);
    taken = now;
    // The monitor goes off only while it is empty: once on again it would count the time it was
    // off as one long delay, unless it was cleared in between.
    if (!idle && busyShare < IDLE_SHARE) setIdle(true);
    monitor.reset();
    idleMaxMs = 0;
    awakeMaxMs = 0;
    return delay;
  };

  return {
    takeDelay,
    stop: () => {
      clearInterval(timer);
      monitor.disable();
      observer.disconnect();
    },
  };
}

function maybeSlept(before: Usage, after: Usage, ms: number): boolean {
  if (ms < MAYBE_SLEPT_MS) return false;
  return before.cpuMs === null || after.cpuMs === null || after.cpuMs - before.cpuMs < ms / 10;
}
