import type { WSClientType } from "@getpaseo/protocol/daemon-clients";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { scrubHiddenAgents, type AgentView } from "./agent-view.js";

/**
 * Sockets agents use (docs/hidden-chats.md): the `paseo` CLI an agent runs, agent-home's scripts,
 * MCP clients, and another daemon calling on an agent's behalf. The owner's app says "mobile" or
 * "browser"; plugins also say "cli" but run with the daemon's trust, so they are not agents.
 */
export function isAgentFacingClient(input: {
  clientType: WSClientType;
  lifecycle: "reconnectable" | "ephemeral-plugin";
}): boolean {
  return (
    (input.clientType === "cli" || input.clientType === "mcp") &&
    input.lifecycle !== "ephemeral-plugin"
  );
}

/** One socket's view of hidden chats. The owner's app sees everything and every message. */
export interface SocketAgentView extends AgentView {
  isAgentFacing(): boolean;
  /** An outbound message this socket must not get at all (see isNewsAboutHiddenChat). */
  isHiddenNews(msg: SessionOutboundMessage): boolean;
  /** An outbound message with hidden chats left out of its lists, links and owner relays. */
  visible(msg: SessionOutboundMessage): SessionOutboundMessage;
}

export function createSocketAgentView(
  storage: { isHiddenFromAgents(agentId: string): boolean; hasHiddenChats(): boolean },
  isAgentFacing: () => boolean = () => false,
): SocketAgentView {
  const view: SocketAgentView = {
    isAgentFacing,
    hides: (agentId) => isAgentFacing() && storage.isHiddenFromAgents(agentId),
    isHiddenNews: (msg) =>
      isAgentFacing() && storage.hasHiddenChats() && isNewsAboutHiddenChat(msg, view),
    // Also with no hidden chat left: an owner relay still names the chat it came from.
    visible: (msg) => (isAgentFacing() ? scrubHiddenChats(msg, view) : msg),
  };
  return view;
}

/** Why an agent socket's wait ended: the owner hid the chat it waited on. */
export const HIDDEN_FROM_AGENTS = "hidden-from-agents";

/** One socket's waits, by chat, so hiding a chat can end them (Session.announceHiddenToAgents). */
export class HiddenChatWaits {
  private readonly waits = new Map<string, Set<AbortController>>();

  /** Aborts `controller` with HIDDEN_FROM_AGENTS if `agentId` is hidden; call the result when the wait ends. */
  track(agentId: string, controller: AbortController): () => void {
    let controllers = this.waits.get(agentId);
    if (!controllers) {
      controllers = new Set();
      this.waits.set(agentId, controllers);
    }
    controllers.add(controller);
    const tracked = controllers;
    return () => {
      tracked.delete(controller);
      if (tracked.size === 0 && this.waits.get(agentId) === tracked) this.waits.delete(agentId);
    };
  }

  hide(agentId: string): void {
    const controllers = this.waits.get(agentId);
    this.waits.delete(agentId);
    for (const controller of controllers ?? []) controller.abort(HIDDEN_FROM_AGENTS);
  }
}

// The last two say who sends. Nothing on such a socket proves it is that chat, so a hidden chat
// sends and asks with its agent tools, which the daemon ties to the chat.
const INBOUND_AGENT_KEYS = [
  "agentId",
  "parentAgentId",
  "subagentId",
  "targetAgentId",
  "sourceAgentId",
  "askerAgentId",
] as const;

/** The hidden chat an agent-facing request names, if any; the request then answers "not found". */
export function hiddenAgentInRequest(msg: SessionInboundMessage, view: AgentView): string | null {
  // A sync request, such as one for a chat's queue, names the chat in `args`.
  const holders: object[] = "args" in msg && msg.args ? [msg, msg.args] : [msg];
  for (const holder of holders) {
    for (const key of INBOUND_AGENT_KEYS) {
      const id: unknown = Reflect.get(holder, key);
      if (typeof id === "string" && view.hides(id.trim())) return id.trim();
    }
  }
  const ids = "agentIds" in msg ? msg.agentIds : undefined;
  if (Array.isArray(ids)) {
    for (const id of ids) if (typeof id === "string" && view.hides(id.trim())) return id.trim();
  }
  return null;
}

export const OWNER_ONLY = "Only the owner's app can do this";

/** Why an agent-facing socket's request is refused before it runs; null lets it through. */
export function agentSocketRefusal(
  msg: SessionInboundMessage,
  view: Pick<SocketAgentView, "hides" | "isAgentFacing">,
): { error: string; code: string } | null {
  if (!view.isAgentFacing()) return null;
  const hiddenAgentId = hiddenAgentInRequest(msg, view);
  if (hiddenAgentId) return { error: `Agent not found: ${hiddenAgentId}`, code: "agent_not_found" };
  // A workspace create carries its first agent's create inside it.
  const agent = "agent" in msg ? msg.agent : undefined;
  return createRefusal(msg, view) ?? createRefusal(agent, view);
}

/**
 * What a hidden chat starts is hidden too, and a hidden chat speaks to visible ones for the owner.
 * So on an agent-facing socket no create may start hidden, by the flag or by a hidden caller.
 */
function createRefusal(create: unknown, view: AgentView): { error: string; code: string } | null {
  if (!create || typeof create !== "object") return null;
  if ("hiddenFromAgents" in create && create.hiddenFromAgents === true)
    return { error: OWNER_ONLY, code: "access_denied" };
  const caller = "callerAgentId" in create ? create.callerAgentId : undefined;
  if (typeof caller !== "string" || !view.hides(caller.trim())) return null;
  return {
    error: `Agent not found: ${caller.trim()}. A hidden chat cannot start work here. Use the create_agent or create_workspace tool.`,
    code: "agent_not_found",
  };
}

/**
 * News an agent-facing socket must not hear: an unrequested message (an update, a stream event)
 * about a hidden chat. Replies and the progress of the socket's own creates (keyed by
 * `idempotencyKey`) pass: a request that names a hidden chat or would start one is refused before
 * it runs (agentSocketRefusal).
 *
 * An `agent_update` remove passes: the agent updates service sends one about a hidden chat only
 * when the owner hides it (Session.announceHiddenToAgents), so the socket drops a chat it knew.
 */
export function isNewsAboutHiddenChat(msg: SessionOutboundMessage, view: AgentView): boolean {
  if (msg.type === "agent_update" && msg.payload.kind === "remove") return false;
  const payload = "payload" in msg ? msg.payload : undefined;
  if (!payload || typeof payload !== "object") return false;
  if ("requestId" in payload || "idempotencyKey" in payload) return false;
  if ("agentId" in payload && typeof payload.agentId === "string" && view.hides(payload.agentId))
    return true;
  const agent = "agent" in payload ? payload.agent : undefined;
  return Boolean(
    agent &&
    typeof agent === "object" &&
    "id" in agent &&
    typeof agent.id === "string" &&
    view.hides(agent.id),
  );
}

/** A message with hidden chats left out of its lists and links (see scrubHiddenAgents). */
export function scrubHiddenChats(
  msg: SessionOutboundMessage,
  view: AgentView,
): SessionOutboundMessage {
  // scrubHiddenAgents only removes list items and link fields, so the message keeps its type.
  return scrubHiddenAgents(msg, view) as SessionOutboundMessage;
}
