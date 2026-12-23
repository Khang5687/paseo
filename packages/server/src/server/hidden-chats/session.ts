import type pino from "pino";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import type { AgentManager } from "../agent/agent-manager.js";

type HiddenSetRequest = Extract<SessionInboundMessage, { type: "agent.hidden.set.request" }>;
type DraftsTakeRequest = Extract<
  SessionInboundMessage,
  { type: "agent.owner_drafts.take.request" }
>;

export interface HiddenChatsSessionDependencies {
  emit: (msg: SessionOutboundMessage, source?: object) => void;
  agentManager: Pick<AgentManager, "setHiddenFromAgents" | "takeOwnerDrafts">;
  /** Agent-facing sockets may not hide or show chats, nor take the owner's old drafts. */
  isAgentFacing: () => boolean;
  logger: pino.Logger;
}

const OWNER_ONLY = "Only the owner's app can do this";

/**
 * The `agent.hidden.*` and `agent.owner_drafts.*` requests of one client session. Fork-only
 * (docs/hidden-chats.md). Requests name exact ids: the app always holds them.
 */
export class HiddenChatsSession {
  constructor(private readonly deps: HiddenChatsSessionDependencies) {}

  dispatch(msg: SessionInboundMessage, source?: object): Promise<void> | undefined {
    if (msg.type === "agent.hidden.set.request") return this.handleHiddenSet(msg, source);
    if (msg.type === "agent.owner_drafts.take.request") return this.handleDraftsTake(msg, source);
    return undefined;
  }

  private async handleHiddenSet(msg: HiddenSetRequest, source?: object): Promise<void> {
    const error = await this.run(msg.agentId, () =>
      this.deps.agentManager.setHiddenFromAgents(msg.agentId, msg.hidden),
    );
    this.deps.emit(
      {
        type: "agent.hidden.set.response",
        payload: { requestId: msg.requestId, agentId: msg.agentId, hidden: msg.hidden, error },
      },
      source,
    );
  }

  private async handleDraftsTake(msg: DraftsTakeRequest, source?: object): Promise<void> {
    const error = await this.run(msg.agentId, () =>
      this.deps.agentManager.takeOwnerDrafts(msg.agentId, msg.draftIds),
    );
    this.deps.emit(
      {
        type: "agent.owner_drafts.take.response",
        payload: { requestId: msg.requestId, agentId: msg.agentId, error },
      },
      source,
    );
  }

  private async run(agentId: string, change: () => Promise<unknown>): Promise<string | null> {
    if (this.deps.isAgentFacing()) return OWNER_ONLY;
    try {
      await change();
      return null;
    } catch (error) {
      this.deps.logger.warn({ err: error, agentId }, "Hidden chats request failed");
      return getErrorMessage(error);
    }
  }
}
