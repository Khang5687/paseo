import type pino from "pino";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import type { ScriptJobs } from "./index.js";

type StartRequest = Extract<SessionInboundMessage, { type: "agent.script_job.start.request" }>;
type EndRequest = Extract<SessionInboundMessage, { type: "agent.script_job.end.request" }>;

/** The `agent.script_job.*` requests of one client session. Fork-only (docs/script-jobs.md). */
export class ScriptJobsSession {
  constructor(
    private readonly emit: (msg: SessionOutboundMessage, source?: object) => void,
    private readonly jobs: ScriptJobs,
    private readonly resolveAgentId: (
      identifier: string,
    ) => Promise<{ ok: true; agentId: string } | { ok: false; error: string }>,
    private readonly logger: pino.Logger,
  ) {}

  dispatch(msg: SessionInboundMessage, source?: object): Promise<void> | undefined {
    if (msg.type === "agent.script_job.start.request") return this.handleStart(msg, source);
    if (msg.type === "agent.script_job.end.request") return this.handleEnd(msg, source);
    return undefined;
  }

  private async handleStart(msg: StartRequest, source?: object): Promise<void> {
    const respond = (
      agentId: string,
      result: { jobId: string; estimateMs: number | null } | { error: string },
    ) =>
      this.emit(
        {
          type: "agent.script_job.start.response",
          payload:
            "error" in result
              ? {
                  requestId: msg.requestId,
                  agentId,
                  jobId: null,
                  estimateMs: null,
                  error: result.error,
                }
              : { requestId: msg.requestId, agentId, ...result, error: null },
        },
        source,
      );
    const resolved = await this.resolveAgentId(msg.agentId);
    if (!resolved.ok) {
      respond(msg.agentId, { error: resolved.error });
      return;
    }
    try {
      const started = await this.jobs.startJob({
        agentId: resolved.agentId,
        name: msg.name,
        logPath: msg.logPath,
        ...(msg.pid !== undefined ? { pid: msg.pid } : {}),
      });
      respond(resolved.agentId, { jobId: started.jobId, estimateMs: started.estimateMs ?? null });
    } catch (error) {
      this.logger.warn({ err: error, agentId: resolved.agentId }, "Script job start failed");
      respond(resolved.agentId, { error: getErrorMessage(error) });
    }
  }

  private async handleEnd(msg: EndRequest, source?: object): Promise<void> {
    let accepted = false;
    let error: string | null = null;
    try {
      accepted = await this.jobs.endJob({
        jobId: msg.jobId,
        status: msg.status,
        ...(msg.summary !== undefined ? { summary: msg.summary } : {}),
      });
    } catch (err) {
      error = getErrorMessage(err);
    }
    this.emit(
      {
        type: "agent.script_job.end.response",
        payload: { requestId: msg.requestId, jobId: msg.jobId, accepted, error },
      },
      source,
    );
  }
}
