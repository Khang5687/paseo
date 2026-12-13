import { randomUUID } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import { writeJsonFileAtomic } from "../../atomic-file.js";
import type {
  AgentBackgroundWorkJob,
  DaemonBackgroundWorkInput,
  DaemonBackgroundWorkKey,
} from "../background-work/index.js";

// Fork-only. A long script an agent started (a fork build) registers here through
// `paseo job start|end` and shows as one of that agent's background work items. See
// docs/script-jobs.md for the rules: the time estimate, the dead-process check, the ended row.

/** How many earlier ok runs the estimate looks at. */
const ESTIMATE_RUNS = 5;
/** How many ok durations the file keeps per name. */
const KEPT_DURATIONS = 10;
/** A job whose process lives on but never reports its end fails after this long. */
export const MAX_RUN_MS = 24 * 60 * 60 * 1000;
/** An ended job stays listed this long, so its row says how it went and its log stays a tap away. */
export const ENDED_ROW_MS = 60 * 60 * 1000;
const POLL_MS = 5_000;
const TAIL_BYTES = 16 * 1024;
const TAIL_LINES = 20;
const MAX_LINE_CHARS = 400;
// CSI and OSC escape sequences; build logs are full of colors.
// eslint-disable-next-line no-control-regex -- matching terminal escapes is the point.
const ANSI_PATTERN = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;

export const DEAD_PROCESS_SUMMARY = "The script stopped without reporting its end.";
export const TOO_LONG_SUMMARY = "No end reported after 24 hours.";

const runningJobSchema = z.object({
  id: z.string(),
  name: z.string(),
  agentId: z.string(),
  logPath: z.string(),
  pid: z.number().optional(),
  startedAt: z.string(),
  estimateMs: z.number().optional(),
});
const storedStateSchema = z.object({
  running: z.array(runningJobSchema),
  durations: z.record(z.string(), z.array(z.number())),
});
type RunningJob = z.infer<typeof runningJobSchema>;

interface EndedJob {
  job: RunningJob;
  status: "ok" | "failed";
  endedAt: string;
  summary?: string;
  timer: NodeJS.Timeout;
}

export interface ScriptJobEndedEvent {
  agentId: string;
  jobId: string;
  name: string;
  status: "ok" | "failed";
  durationMs: number;
  summary?: string;
}

interface Dependencies {
  paseoHome: string;
  logger: Logger;
  backgroundWork: {
    setDaemonBackgroundWork(input: DaemonBackgroundWorkInput): void;
    removeDaemonBackgroundWork(key: DaemonBackgroundWorkKey): void;
  };
  agentExists(agentId: string): Promise<boolean>;
  onEnded(event: ScriptJobEndedEvent): void;
  now?: () => number;
  isAlive?: (pid: number) => boolean;
  pollMs?: number;
}

/** Median of the last `ESTIMATE_RUNS` ok durations, oldest first; undefined when none. */
export function estimateDurationMs(durations: readonly number[]): number | undefined {
  const recent = durations.slice(-ESTIMATE_RUNS).toSorted((left, right) => left - right);
  if (recent.length === 0) return undefined;
  const middle = Math.floor(recent.length / 2);
  return recent.length % 2 === 1
    ? recent[middle]
    : Math.round((recent[middle - 1] + recent[middle]) / 2);
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, it is just someone else's.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The last lines of a log, without terminal colors, at most `TAIL_LINES`. */
export async function readLogTail(path: string): Promise<string[]> {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    const lines = buffer
      .toString("utf8")
      .replace(ANSI_PATTERN, "")
      .split(/\r?\n|\r/);
    // A read that starts mid-file starts mid-line.
    if (length < size) lines.shift();
    return lines
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0)
      .slice(-TAIL_LINES)
      .map((line) => (line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line));
  } finally {
    await handle.close();
  }
}

export interface ScriptJobStartInput {
  agentId: string;
  name: string;
  /** Absolute path of the script's log. */
  logPath: string;
  /** The script's process; the job fails when it is gone without an end. */
  pid?: number;
}

export interface ScriptJobs {
  /** Reads the saved state: running jobs come back, dead ones fail at once. */
  start(): Promise<void>;
  startJob(input: ScriptJobStartInput): Promise<{ jobId: string; estimateMs: number | undefined }>;
  /** False when the job is not running here (already ended, or unknown). */
  endJob(input: { jobId: string; status: string; summary?: string }): Promise<boolean>;
  /** Runs the dead-process and time-cap checks now; tests call it instead of waiting. */
  poll(): Promise<void>;
  close(): Promise<void>;
}

export function createScriptJobs(deps: Dependencies): ScriptJobs {
  const file = join(deps.paseoHome, "script-jobs.json");
  const now = deps.now ?? Date.now;
  const isAlive = deps.isAlive ?? processIsAlive;
  const running = new Map<string, RunningJob>();
  const ended = new Map<string, EndedJob>();
  const tails = new Map<string, string[]>();
  let durations: Record<string, number[]> = {};
  let poller: NodeJS.Timeout | null = null;
  let polling = false;
  let writes = Promise.resolve();
  let closed = false;

  function persist(): Promise<void> {
    const state = { running: [...running.values()], durations };
    writes = writes
      .then(() => writeJsonFileAtomic(file, state))
      .catch((err: unknown) => deps.logger.warn({ err }, "Could not save script jobs"));
    return writes;
  }

  function publish(job: RunningJob, end?: EndedJob): void {
    const state: AgentBackgroundWorkJob = {
      logPath: job.logPath,
      ...(job.estimateMs !== undefined ? { estimateMs: job.estimateMs } : {}),
      status: end?.status ?? "running",
      ...(end ? { endedAt: end.endedAt } : {}),
      ...(end?.summary ? { summary: end.summary } : {}),
    };
    deps.backgroundWork.setDaemonBackgroundWork({
      agentId: job.agentId,
      namespace: "script-job",
      id: job.id,
      kind: "script-job",
      description: job.name,
      startedAt: job.startedAt,
      outputTail: tails.get(job.id),
      countsAsRunning: !end,
      canStop: false,
      job: state,
      stop: async () => {
        throw new Error("A script job ends from its own script");
      },
    });
  }

  async function refreshTail(job: RunningJob): Promise<void> {
    const lines = await readLogTail(job.logPath).catch(() => null);
    if (lines) tails.set(job.id, lines);
  }

  function ensurePolling(): void {
    if (poller || closed || running.size === 0) return;
    poller = setInterval(() => void poll(), deps.pollMs ?? POLL_MS);
    poller.unref?.();
  }

  function stopPollingWhenIdle(): void {
    if (running.size > 0 || !poller) return;
    clearInterval(poller);
    poller = null;
  }

  async function poll(): Promise<void> {
    if (polling) return;
    polling = true;
    try {
      for (const job of running.values()) {
        if (job.pid !== undefined && !isAlive(job.pid)) {
          await finish(job, "failed", DEAD_PROCESS_SUMMARY);
          continue;
        }
        if (now() - Date.parse(job.startedAt) > MAX_RUN_MS) {
          await finish(job, "failed", TOO_LONG_SUMMARY);
          continue;
        }
        await refreshTail(job);
        if (running.has(job.id)) publish(job);
      }
    } finally {
      polling = false;
    }
  }

  async function finish(job: RunningJob, status: "ok" | "failed", summary?: string) {
    if (!running.delete(job.id)) return;
    const durationMs = Math.max(0, now() - Date.parse(job.startedAt));
    if (status === "ok") {
      durations[job.name] = [...(durations[job.name] ?? []), durationMs].slice(-KEPT_DURATIONS);
    }
    await refreshTail(job);
    const end: EndedJob = {
      job,
      status,
      endedAt: new Date(now()).toISOString(),
      ...(summary ? { summary } : {}),
      timer: setTimeout(() => forgetEnded(job.id), ENDED_ROW_MS),
    };
    end.timer.unref?.();
    ended.set(job.id, end);
    publish(job, end);
    stopPollingWhenIdle();
    await persist();
    deps.onEnded({
      agentId: job.agentId,
      jobId: job.id,
      name: job.name,
      status,
      durationMs,
      ...(summary ? { summary } : {}),
    });
  }

  function forgetEnded(jobId: string): void {
    const end = ended.get(jobId);
    if (!end) return;
    clearTimeout(end.timer);
    ended.delete(jobId);
    tails.delete(jobId);
    deps.backgroundWork.removeDaemonBackgroundWork({
      agentId: end.job.agentId,
      namespace: "script-job",
      id: jobId,
    });
  }

  return {
    async start(): Promise<void> {
      const stored = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (stored === null) return;
      const parsed = storedStateSchema.safeParse(JSON.parse(stored));
      if (!parsed.success) {
        deps.logger.warn({ issues: parsed.error.issues }, "Ignoring unreadable script jobs file");
        return;
      }
      durations = parsed.data.durations;
      for (const job of parsed.data.running) {
        running.set(job.id, job);
        await refreshTail(job);
        publish(job);
      }
      ensurePolling();
      // A job whose script died while the daemon was down fails now, not one poll later.
      await poll();
    },

    async startJob(input) {
      const name = input.name.trim();
      if (!name) throw new Error("A job needs a name");
      if (!isAbsolute(input.logPath)) throw new Error("The log path must be absolute");
      if (!(await deps.agentExists(input.agentId))) {
        throw new Error(`Unknown agent '${input.agentId}'`);
      }
      const estimateMs = estimateDurationMs(durations[name] ?? []);
      const job: RunningJob = {
        id: `job_${randomUUID()}`,
        name,
        agentId: input.agentId,
        logPath: input.logPath,
        ...(input.pid !== undefined ? { pid: input.pid } : {}),
        startedAt: new Date(now()).toISOString(),
        ...(estimateMs !== undefined ? { estimateMs } : {}),
      };
      running.set(job.id, job);
      await refreshTail(job);
      publish(job);
      ensurePolling();
      await persist();
      return { jobId: job.id, estimateMs };
    },

    async endJob(input) {
      const job = running.get(input.jobId);
      if (!job) return false;
      const summary = input.summary?.trim();
      await finish(job, input.status === "ok" ? "ok" : "failed", summary || undefined);
      return true;
    },

    poll,

    async close(): Promise<void> {
      closed = true;
      clearInterval(poller ?? undefined);
      poller = null;
      for (const end of ended.values()) clearTimeout(end.timer);
      await writes;
    },
  };
}
