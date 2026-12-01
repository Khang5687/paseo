import type pino from "pino";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { SpendChat } from "@getpaseo/protocol/spend/schemas";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import type { AgentMessageQueueDispatcher } from "../agent/agent-message-queue.js";
import type { ProjectRegistry, WorkspaceRegistry } from "../workspace-registry.js";
import type { SpendTracker } from "./tracker.js";

type ReportRequest = Extract<SessionInboundMessage, { type: "spend.get_report.request" }>;
type PauseRequest = Extract<SessionInboundMessage, { type: "agent.pause.set.request" }>;

export interface SpendSessionDependencies {
  emit: (msg: SessionOutboundMessage, source?: object) => void;
  tracker: SpendTracker;
  agentManager: Pick<AgentManager, "getAgent" | "setPaused">;
  agentStorage: Pick<AgentStorage, "get">;
  agentMessageQueue: Pick<AgentMessageQueueDispatcher, "drainIfIdle">;
  workspaceRegistry: Pick<WorkspaceRegistry, "get">;
  projectRegistry: Pick<ProjectRegistry, "get">;
  resolveAgentId: (
    identifier: string,
  ) => Promise<{ ok: true; agentId: string } | { ok: false; error: string }>;
  logger: pino.Logger;
}

/** The `spend.*` and `agent.pause.*` requests of one client session. Fork-only (docs/spend.md). */
export class SpendSession {
  constructor(private readonly deps: SpendSessionDependencies) {}

  dispatch(msg: SessionInboundMessage, source?: object): Promise<void> | undefined {
    if (msg.type === "spend.get_report.request") return this.handleReport(msg, source);
    if (msg.type === "agent.pause.set.request") return this.handlePause(msg, source);
    return undefined;
  }

  private async handleReport(msg: ReportRequest, source?: object): Promise<void> {
    try {
      const report = this.deps.tracker.report({
        todayStartMs: msg.todayStartMs,
        weekStartMs: msg.weekStartMs,
      });
      const chats = await Promise.all(report.chats.map((chat) => this.describe(chat)));
      this.deps.emit(
        {
          type: "spend.get_report.response",
          payload: {
            requestId: msg.requestId,
            chats,
            unknownToday: report.unknownToday,
            unknownWeek: report.unknownWeek,
            error: null,
          },
        },
        source,
      );
    } catch (error) {
      this.deps.logger.warn({ err: error }, "Spend report failed");
      this.deps.emit(
        {
          type: "spend.get_report.response",
          payload: {
            requestId: msg.requestId,
            chats: [],
            unknownToday: 0,
            unknownWeek: 0,
            error: getErrorMessage(error),
          },
        },
        source,
      );
    }
  }

  private async describe(chat: {
    agentId: string;
    workspaceId?: string;
    todayUsd: number;
    weekUsd: number;
  }): Promise<SpendChat> {
    const live = this.deps.agentManager.getAgent(chat.agentId);
    const stored = await this.deps.agentStorage.get(chat.agentId);
    const workspaceId = live?.workspaceId ?? stored?.workspaceId ?? chat.workspaceId ?? null;
    const workspace = workspaceId ? await this.deps.workspaceRegistry.get(workspaceId) : null;
    const project = workspace ? await this.deps.projectRegistry.get(workspace.projectId) : null;
    return {
      agentId: chat.agentId,
      title: stored?.title ?? live?.config.title ?? null,
      workspaceId,
      // A removed project has no name to show; its chats join "No project" instead of a nameless row each.
      projectId: project ? project.projectId : null,
      projectName: project ? (project.customName ?? project.displayName) : null,
      // A chat deleted since it spent counts too; it shows as archived.
      archived: stored ? Boolean(stored.archivedAt) : !live,
      todayUsd: chat.todayUsd,
      weekUsd: chat.weekUsd,
    };
  }

  private async handlePause(msg: PauseRequest, source?: object): Promise<void> {
    const respond = (agentId: string, error: string | null) =>
      this.deps.emit(
        {
          type: "agent.pause.set.response",
          payload: { requestId: msg.requestId, agentId, paused: msg.paused, error },
        },
        source,
      );
    const resolved = await this.deps.resolveAgentId(msg.agentId);
    if (!resolved.ok) {
      respond(msg.agentId, resolved.error);
      return;
    }
    try {
      await this.deps.agentManager.setPaused(resolved.agentId, msg.paused);
      // A resume sends what waited: the queue's head now, agent messages on the state change.
      if (!msg.paused) this.deps.agentMessageQueue.drainIfIdle(resolved.agentId);
      respond(resolved.agentId, null);
    } catch (error) {
      this.deps.logger.warn({ err: error, agentId: resolved.agentId }, "Pause failed");
      respond(resolved.agentId, getErrorMessage(error));
    }
  }
}
