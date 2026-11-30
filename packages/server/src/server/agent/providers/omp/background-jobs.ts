import stripAnsi from "strip-ansi";
import { z } from "zod";
import type { AgentBackgroundWorkInput } from "../../background-work/index.js";

/** Lines kept per job: the details sheet shows 20, the list row the last 2. */
const OUTPUT_TAIL_LINES = 20;
const OUTPUT_LINE_CHARS = 300;
/** Output alone republishes at most this often; starts, ends and waits publish at once. */
const OUTPUT_PUBLISH_INTERVAL_MS = 1000;
const TERMINAL_STATES = new Set(["completed", "failed", "cancelled"]);

interface JobDetails {
  outputTail: string[];
}

interface WaitedJob {
  id: string;
  type: string;
  status: string;
}

export interface OmpBackgroundJobDetailsOptions {
  /** Called when a job's output tail or wait state changed and the list should be republished. */
  onChange: () => void;
  outputPublishIntervalMs?: number;
}

/**
 * What OMP's RPC frames add to the job list the background-work extension reports. A `bash` or
 * `eval` call with `async: true` ends with `details.async = {state: "running", jobId}`, the job
 * keeps sending `tool_execution_update` frames under the same tool call id with its output and
 * state, and the `wait` tool reports the jobs it blocks on every 500 ms. The extension owns which
 * jobs exist; this adds each job's output tail and whether the agent is waiting on it.
 */
export class OmpBackgroundJobDetails {
  private readonly details = new Map<string, JobDetails>();
  private readonly jobIdByToolCallId = new Map<string, string>();
  /** Null while no `wait` call runs. Empty until its first report: then it waits on every job. */
  private waitedOn: ReadonlySet<string> | null = null;
  private waitToolCallId: string | null = null;
  private changeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: OmpBackgroundJobDetailsOptions) {}

  toolStarted(toolCallId: string, toolName: string): void {
    if (toolName !== "wait") return;
    this.waitToolCallId = toolCallId;
    this.waitedOn = new Set();
    this.changedNow();
  }

  toolUpdated(toolCallId: string, toolName: string, partialResult: unknown): void {
    if (toolName === "wait" && toolCallId === this.waitToolCallId) {
      this.applyWaitReport(readWaitedJobs(partialResult), true);
      return;
    }
    const jobId = this.jobIdByToolCallId.get(toolCallId);
    const job = jobId ? this.details.get(jobId) : undefined;
    if (!jobId || !job) return;
    const state = readAsyncState(partialResult);
    if (state && TERMINAL_STATES.has(state.state)) {
      this.removeJob(jobId);
      return;
    }
    const outputTail = readOutputTail(partialResult);
    if (outputTail && !sameLines(outputTail, job.outputTail)) {
      job.outputTail = outputTail;
      this.changedSoon();
    }
  }

  toolEnded(toolCallId: string, toolName: string, result: unknown): void {
    if (toolName === "wait") {
      if (toolCallId === this.waitToolCallId) {
        this.waitToolCallId = null;
        this.waitedOn = null;
        this.applyWaitReport(readWaitedJobs(result), false);
      }
      return;
    }
    if (toolName !== "bash" && toolName !== "eval") return;
    const state = readAsyncState(result);
    if (state?.state !== "running" || state.type === "task") return;
    this.jobIdByToolCallId.set(toolCallId, state.jobId);
    this.details.set(state.jobId, { outputTail: readOutputTail(result) ?? [] });
    this.changedNow();
  }

  /** The extension's jobs, with the tail and wait state this has seen for each. */
  decorate(items: readonly AgentBackgroundWorkInput[]): AgentBackgroundWorkInput[] {
    const waitsOnAll = this.waitedOn?.size === 0;
    return items.map((item) => {
      const decorated: AgentBackgroundWorkInput = { ...item };
      const outputTail = this.details.get(item.id)?.outputTail;
      if (outputTail?.length) decorated.outputTail = outputTail;
      if (waitsOnAll || this.waitedOn?.has(item.id)) decorated.waitedOn = true;
      return decorated;
    });
  }

  /** The OMP process is gone, and its jobs with it. */
  clear(): void {
    this.cancelChange();
    this.details.clear();
    this.jobIdByToolCallId.clear();
    this.waitedOn = null;
    this.waitToolCallId = null;
  }

  private applyWaitReport(jobs: WaitedJob[] | null, waiting: boolean): void {
    if (jobs) {
      const running = new Set<string>();
      for (const job of jobs) {
        if (job.type === "task") continue;
        if (TERMINAL_STATES.has(job.status)) {
          this.details.delete(job.id);
          continue;
        }
        running.add(job.id);
      }
      if (waiting) this.waitedOn = running;
    }
    this.changedNow();
  }

  private removeJob(jobId: string): void {
    this.details.delete(jobId);
    for (const [toolCallId, id] of this.jobIdByToolCallId) {
      if (id === jobId) this.jobIdByToolCallId.delete(toolCallId);
    }
    this.changedNow();
  }

  private changedSoon(): void {
    if (this.changeTimer) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      this.options.onChange();
    }, this.options.outputPublishIntervalMs ?? OUTPUT_PUBLISH_INTERVAL_MS);
  }

  private changedNow(): void {
    this.cancelChange();
    this.options.onChange();
  }

  private cancelChange(): void {
    if (!this.changeTimer) return;
    clearTimeout(this.changeTimer);
    this.changeTimer = null;
  }
}

const AsyncStateSchema = z.object({
  details: z.object({
    async: z.object({ state: z.string(), jobId: z.string().min(1), type: z.string().optional() }),
  }),
});

const WaitReportSchema = z.object({
  details: z.object({
    op: z.literal("wait"),
    jobs: z.array(
      z.object({
        id: z.string().min(1),
        status: z.string(),
        type: z.string().optional(),
        label: z.string().optional(),
      }),
    ),
  }),
});

const ToolContentSchema = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});

function readAsyncState(result: unknown): { state: string; jobId: string; type: string } | null {
  const parsed = AsyncStateSchema.safeParse(result);
  if (!parsed.success) return null;
  const { state, jobId, type } = parsed.data.details.async;
  return { state, jobId, type: type ?? "bash" };
}

function readWaitedJobs(result: unknown): WaitedJob[] | null {
  const parsed = WaitReportSchema.safeParse(result);
  if (!parsed.success) return null;
  return parsed.data.details.jobs.map((job) => ({
    id: job.id,
    status: job.status,
    type: job.type ?? "bash",
  }));
}

/** OMP sends the job's whole output preview each time; keep its last lines. */
function readOutputTail(result: unknown): string[] | null {
  const parsed = ToolContentSchema.safeParse(result);
  if (!parsed.success) return null;
  const text = parsed.data.content
    .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
    .join("");
  const trimmed = stripAnsi(text).replace(/\s+$/, "");
  if (!trimmed) return [];
  return trimmed
    .split(/\r?\n/)
    .slice(-OUTPUT_TAIL_LINES)
    .map((line) => line.slice(0, OUTPUT_LINE_CHARS));
}

function sameLines(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((line, index) => line === right[index]);
}
