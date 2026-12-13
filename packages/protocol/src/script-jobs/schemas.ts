import { z } from "zod";

// Fork-only (Khang5687/paseo): script jobs. A long script an agent starts (a fork build) tells the
// local daemon its name, log and end through `paseo job start|end`; the daemon shows it as one of
// the agent's background work items (kind "script-job"). Gate every request on
// `server_info.features.scriptJobs`; upstream daemons never send it. See docs/script-jobs.md.

/** Starts a job on an agent. `pid` is the process whose exit without `end` fails the job. */
export const ScriptJobStartRequestSchema = z.object({
  type: z.literal("agent.script_job.start.request"),
  requestId: z.string(),
  agentId: z.string(),
  name: z.string(),
  logPath: z.string(),
  pid: z.number().int().positive().optional(),
});

export const ScriptJobStartResponseSchema = z.object({
  type: z.literal("agent.script_job.start.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    jobId: z.string().nullable(),
    // Expected run time in ms from earlier ok runs of the same name; null when none is known.
    estimateMs: z.number().nullable(),
    error: z.string().nullable(),
  }),
});

/** Ends a job. `status` is "ok" or "failed"; open so a later state does not break old daemons. */
export const ScriptJobEndRequestSchema = z.object({
  type: z.literal("agent.script_job.end.request"),
  requestId: z.string(),
  jobId: z.string(),
  status: z.string(),
  summary: z.string().optional(),
});

export const ScriptJobEndResponseSchema = z.object({
  type: z.literal("agent.script_job.end.response"),
  payload: z.object({
    requestId: z.string(),
    jobId: z.string(),
    // False when the job had already ended (or never existed on this daemon).
    accepted: z.boolean(),
    error: z.string().nullable(),
  }),
});
