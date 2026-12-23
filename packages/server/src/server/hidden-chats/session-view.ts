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
  for (const key of INBOUND_AGENT_KEYS) {
    const id = key in msg ? msg[key as keyof typeof msg] : undefined;
    if (typeof id === "string" && view.hides(id.trim())) return id.trim();
  }
  const ids = "agentIds" in msg ? msg.agentIds : undefined;
  if (Array.isArray(ids)) {
    for (const id of ids) if (typeof id === "string" && view.hides(id.trim())) return id.trim();
  }
  return null;
}

/**
 * News an agent-facing socket must not hear: an unrequested message (an update, a stream event)
 * about a hidden chat. Replies and the progress of the socket's own creates (keyed by
 * `idempotencyKey`) pass: a request naming a hidden chat is refused before it runs, so these
 * hold one only when the request made it, such as a hidden chat's CLI creating its own hidden
 * subagent.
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
