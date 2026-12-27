import type pino from "pino";
import type { ScheduleTarget } from "@getpaseo/protocol/schedule/types";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import { ScheduleNotFoundError, type ScheduleService } from "../../schedule/service.js";
import { summarizeSchedule } from "../../schedule/summary.js";
import type { SocketAgentView } from "../../hidden-chats/session-view.js";
import { toScheduleScopeTarget, type ScheduleScopeTarget } from "../session-scope-guard.js";

export interface ScheduleSessionHost {
  emit(msg: SessionOutboundMessage): void;
}

export interface ScheduleSessionOptions {
  host: ScheduleSessionHost;
  scheduleService: ScheduleService;
  /** What this socket may see (docs/hidden-chats.md). */
  view: Pick<SocketAgentView, "hides" | "isAgentFacing">;
  findAgent(agentId: string): Promise<{ ok: true } | { ok: false; error: string }>;
  logger: pino.Logger;
  /** Flushes pending live-heartbeat sync deltas before mutation RPC responses are emitted. */
  flushLiveHeartbeats: () => Promise<void>;
}

export class ScheduleSession {
  private readonly host: ScheduleSessionHost;
  private readonly scheduleService: ScheduleService;
  private readonly view: ScheduleSessionOptions["view"];
  private readonly findAgent: ScheduleSessionOptions["findAgent"];
  private readonly logger: pino.Logger;
  private readonly flushLiveHeartbeats: () => Promise<void>;

  constructor(options: ScheduleSessionOptions) {
    this.host = options.host;
    this.scheduleService = options.scheduleService;
    this.view = options.view;
    this.findAgent = options.findAgent;
    this.logger = options.logger;
    this.flushLiveHeartbeats = options.flushLiveHeartbeats;
  }

  private async emitMutationResponse(message: SessionOutboundMessage): Promise<void> {
    await this.flushLiveHeartbeats();
    this.host.emit(message);
  }

  /**
   * An agent-facing socket schedules prompts only for a chat it can find. An unknown id is refused
   * too: if it were accepted, the refusal alone would say that a hidden chat exists.
   */
  private async requireTarget(target: ScheduleTarget): Promise<void> {
    if (target.type !== "agent" || !this.view.isAgentFacing()) return;
    const found = await this.findAgent(target.agentId);
    if (!found.ok) throw new Error(found.error);
  }

  private isOutOfSight(schedule: { target: ScheduleTarget }): boolean {
    return schedule.target.type === "agent" && this.view.hides(schedule.target.agentId);
  }

  /** To an agent-facing socket, a schedule that prompts a hidden chat is not there. */
  private async requireSchedule(id: string): Promise<void> {
    if (!this.view.isAgentFacing()) return;
    if (this.isOutOfSight(await this.scheduleService.inspect(id)))
      throw new ScheduleNotFoundError(id);
  }

  async inspectScheduleTarget(scheduleId: string): Promise<ScheduleScopeTarget | undefined> {
    try {
      const schedule = await this.scheduleService.inspect(scheduleId);
      return toScheduleScopeTarget(schedule.target);
    } catch {
      return undefined;
    }
  }

  private emitScheduleRpcError(
    request: Extract<
      SessionInboundMessage,
      {
        type:
          | "schedule/create"
          | "schedule/list"
          | "schedule/inspect"
          | "schedule/logs"
          | "schedule/pause"
          | "schedule/resume"
          | "schedule/delete"
          | "schedule/run-once"
          | "schedule/update";
      }
    >,
    error: unknown,
  ): void {
    const message = error instanceof Error ? error.message : String(error);
    this.logger.error({ err: error, requestType: request.type }, "Schedule request failed");
    this.host.emit({
      type: "rpc_error",
      payload: {
        requestId: request.requestId,
        requestType: request.type,
        error: message,
        code: "schedule_request_failed",
      },
    });
  }

  async handleScheduleCreateRequest(
    request: Extract<SessionInboundMessage, { type: "schedule/create" }>,
  ): Promise<void> {
    try {
      const target =
        request.target.type === "self"
          ? { type: "agent" as const, agentId: request.target.agentId }
          : request.target;
      await this.requireTarget(target);
      const schedule = await this.scheduleService.create({
        prompt: request.prompt,
        name: request.name,
        cadence: request.cadence,
        target,
        maxRuns: request.maxRuns,
        expiresAt: request.expiresAt,
        runOnCreate: request.runOnCreate,
      });
      await this.emitMutationResponse({
        type: "schedule/create/response",
        payload: {
          requestId: request.requestId,
          schedule: summarizeSchedule(schedule),
          error: null,
        },
      });
    } catch (error) {
      this.emitScheduleRpcError(request, error);
    }
  }

  async handleScheduleListRequest(
    request: Extract<SessionInboundMessage, { type: "schedule/list" }>,
  ): Promise<void> {
    try {
      const schedules = (await this.scheduleService.list()).filter(
        (schedule) => !this.isOutOfSight(schedule),
      );
      this.host.emit({
        type: "schedule/list/response",
        payload: {
          requestId: request.requestId,
          schedules: schedules.map((schedule) => summarizeSchedule(schedule)),
          error: null,
        },
      });
    } catch (error) {
      this.emitScheduleRpcError(request, error);
    }
  }

  async handleScheduleInspectRequest(
    request: Extract<SessionInboundMessage, { type: "schedule/inspect" }>,
  ): Promise<void> {
    try {
      await this.requireSchedule(request.scheduleId);
      const schedule = await this.scheduleService.inspect(request.scheduleId);
      this.host.emit({
        type: "schedule/inspect/response",
        payload: {
          requestId: request.requestId,
          schedule,
          error: null,
        },
      });
    } catch (error) {
      this.emitScheduleRpcError(request, error);
    }
  }

  async handleScheduleLogsRequest(
    request: Extract<SessionInboundMessage, { type: "schedule/logs" }>,
  ): Promise<void> {
    try {
      await this.requireSchedule(request.scheduleId);
      const runs = await this.scheduleService.logs(request.scheduleId);
      this.host.emit({
        type: "schedule/logs/response",
        payload: {
          requestId: request.requestId,
          runs,
          error: null,
        },
      });
    } catch (error) {
      this.emitScheduleRpcError(request, error);
    }
  }

  async handleSchedulePauseRequest(
    request: Extract<SessionInboundMessage, { type: "schedule/pause" }>,
  ): Promise<void> {
    try {
      await this.requireSchedule(request.scheduleId);
      const schedule = await this.scheduleService.pause(request.scheduleId);
      await this.emitMutationResponse({
        type: "schedule/pause/response",
        payload: {
          requestId: request.requestId,
          schedule: summarizeSchedule(schedule),
          error: null,
        },
      });
    } catch (error) {
      this.emitScheduleRpcError(request, error);
    }
  }

  async handleScheduleResumeRequest(
    request: Extract<SessionInboundMessage, { type: "schedule/resume" }>,
  ): Promise<void> {
    try {
      await this.requireSchedule(request.scheduleId);
      const schedule = await this.scheduleService.resume(request.scheduleId);
      await this.emitMutationResponse({
        type: "schedule/resume/response",
        payload: {
          requestId: request.requestId,
          schedule: summarizeSchedule(schedule),
          error: null,
        },
      });
    } catch (error) {
      this.emitScheduleRpcError(request, error);
    }
  }

  async handleScheduleDeleteRequest(
    request: Extract<SessionInboundMessage, { type: "schedule/delete" }>,
  ): Promise<void> {
    try {
      await this.requireSchedule(request.scheduleId);
      await this.scheduleService.delete(request.scheduleId);
      await this.emitMutationResponse({
        type: "schedule/delete/response",
        payload: {
          requestId: request.requestId,
          scheduleId: request.scheduleId,
          error: null,
        },
      });
    } catch (error) {
      this.emitScheduleRpcError(request, error);
    }
  }

  async handleScheduleRunOnceRequest(
    request: Extract<SessionInboundMessage, { type: "schedule/run-once" }>,
  ): Promise<void> {
    try {
      await this.requireSchedule(request.scheduleId);
      const schedule = await this.scheduleService.runOnce(request.scheduleId);
      await this.emitMutationResponse({
        type: "schedule/run-once/response",
        payload: {
          requestId: request.requestId,
          schedule,
          error: null,
        },
      });
    } catch (error) {
      this.emitScheduleRpcError(request, error);
    }
  }

  async handleScheduleUpdateRequest(
    request: Extract<SessionInboundMessage, { type: "schedule/update" }>,
  ): Promise<void> {
    try {
      await this.requireSchedule(request.scheduleId);
      const schedule = await this.scheduleService.update({
        id: request.scheduleId,
        ...(request.name !== undefined ? { name: request.name } : {}),
        ...(request.prompt !== undefined ? { prompt: request.prompt } : {}),
        ...(request.cadence !== undefined ? { cadence: request.cadence } : {}),
        ...(request.newAgentConfig !== undefined ? { newAgentConfig: request.newAgentConfig } : {}),
        ...(request.maxRuns !== undefined ? { maxRuns: request.maxRuns } : {}),
        ...(request.expiresAt !== undefined ? { expiresAt: request.expiresAt } : {}),
      });
      await this.emitMutationResponse({
        type: "schedule/update/response",
        payload: {
          requestId: request.requestId,
          schedule,
          error: null,
        },
      });
    } catch (error) {
      this.emitScheduleRpcError(request, error);
    }
  }
}
