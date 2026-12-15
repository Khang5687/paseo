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
  /** An outbound message with hidden chats left out of its lists and links. */
  visible(msg: SessionOutboundMessage): SessionOutboundMessage;
}

export function createSocketAgentView(
  storage: { isHiddenFromAgents(agentId: string): boolean; hasHiddenChats(): boolean },
  isAgentFacing: () => boolean = () => false,
): SocketAgentView {
  // Checked per message: hiding nothing costs one Set size check.
  const filtering = () => isAgentFacing() && storage.hasHiddenChats();
  const view: SocketAgentView = {
    isAgentFacing,
    hides: (agentId) => isAgentFacing() && storage.isHiddenFromAgents(agentId),
    isHiddenNews: (msg) => filtering() && isNewsAboutHiddenChat(msg, view),
    visible: (msg) => (filtering() ? scrubHiddenChats(msg, view) : msg),
  };
  return view;
}

const INBOUND_AGENT_KEYS = ["agentId", "parentAgentId", "subagentId", "targetAgentId"] as const;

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
 */
export function isNewsAboutHiddenChat(msg: SessionOutboundMessage, view: AgentView): boolean {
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
