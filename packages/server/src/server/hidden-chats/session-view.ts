import type { WSClientType } from "@getpaseo/protocol/daemon-clients";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import {
  findHiddenId,
  mayNeedScrub,
  scrubHiddenAgents,
  type AgentView,
  type HiddenIdRule,
} from "./agent-view.js";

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

/**
 * The hidden chat an agent-facing request names, if any; the request then answers "not found". It
 * looks at every field, whatever its name, so a new one needs no rule here. That includes who sends:
 * nothing on such a socket proves it is that chat, so a hidden chat sends and asks with its agent
 * tools, which the daemon ties to the chat.
 */
export function hiddenAgentInRequest(msg: SessionInboundMessage, view: AgentView): string | null {
  // These answer for themselves, with what an id nobody has gets, so trying ids finds no hidden chat.
  switch (msg.type) {
    case "schedule/create":
      return findHiddenId("agentId" in msg.target ? { ...msg, target: null } : msg, view);
    case "fetch_agents_request":
    case "fetch_agent_history_request":
      return findHiddenId({ ...msg, filter: null }, view);
    default:
      return findHiddenId(msg, view);
  }
}

export const OWNER_ONLY = "Only the owner's app can do this";

/** Why an agent-facing socket's request is refused before it runs; null lets it through. */
export function agentSocketRefusal(
  msg: SessionInboundMessage,
  view: Pick<SocketAgentView, "hides" | "isAgentFacing">,
): { error: string; code: string } | null {
  if (!view.isAgentFacing()) return null;
  // The message it leads to says that the owner's Run box asked for it (docs/run-tells.md).
  if (msg.type === "agent.run_tell.set.request")
    return { error: OWNER_ONLY, code: "access_denied" };
  // A workspace create carries its first agent's create inside it.
  const agent = "agent" in msg ? msg.agent : undefined;
  const refused = createRefusal(msg, view) ?? createRefusal(agent, view);
  if (refused) return refused;
  const hiddenAgentId = hiddenAgentInRequest(msg, view);
  if (!hiddenAgentId) return null;
  return { error: `Agent not found: ${hiddenAgentId}`, code: "agent_not_found" };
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
 * about a hidden chat, so one that still names it once scrubHiddenChats took out its list items and
 * links.
 *
 * An `agent_update` remove passes: the agent updates service sends one about a hidden chat only
 * when the owner hides it (Session.announceHiddenToAgents), so the socket drops a chat it knew.
 */
export function isNewsAboutHiddenChat(msg: SessionOutboundMessage, view: AgentView): boolean {
  if (msg.type === "agent_update" && msg.payload.kind === "remove") return false;
  return replyTo(msg) === null && findHiddenId(scrubHiddenChats(msg, view), view) !== null;
}

/** News to every client that also names the request, or the permission question, behind it. */
const NEWS_WITH_REQUEST_ID: ReadonlySet<SessionOutboundMessage["type"]> = new Set([
  "agent_permission_resolved",
  "agent_archived",
  "agent_deleted",
]);

/** The request a message answers; null for news. */
function replyTo(msg: SessionOutboundMessage): string | null {
  if (NEWS_WITH_REQUEST_ID.has(msg.type)) return null;
  const payload = "payload" in msg ? msg.payload : undefined;
  if (!payload || typeof payload !== "object" || !("requestId" in payload)) return null;
  return typeof payload.requestId === "string" ? payload.requestId : null;
}

/** What a message can be about: a hidden id here is not a link that can go. */
const SUBJECT_KEYS: ReadonlySet<string> = new Set([
  "id",
  "agentId",
  "parentAgentId",
  "authorAgentId",
]);
/** Links the protocol lets a message leave out, but not set to null. */
const OPTIONAL_KEYS: ReadonlySet<string> = new Set(["ownerAgentId", "pausedBy"]);

/**
 * A new field that holds a chat's id gets null, so it never shows it. every-field.test.ts sends a
 * hidden id through every field of every message, and fails when a client could not read the rest.
 */
const socketRule: HiddenIdRule = (key, inContent) => {
  if (OPTIONAL_KEYS.has(key)) return "cut";
  return SUBJECT_KEYS.has(key) && !inContent ? "keep" : "null";
};

/**
 * A message with hidden chats left out of its lists and links (see scrubHiddenAgents). A reply about
 * one becomes "not found": the owner hid the chat while its request ran.
 */
export function scrubHiddenChats(
  msg: SessionOutboundMessage,
  view: AgentView,
): SessionOutboundMessage {
  if (!mayNeedScrub(msg, view)) return msg;
  // The rules keep a message readable by its own schema.
  const scrubbed = scrubHiddenAgents(msg, view, socketRule) as SessionOutboundMessage;
  const requestId = replyTo(scrubbed);
  if (requestId === null || findHiddenId(scrubbed, view) === null) return scrubbed;
  return {
    type: "rpc_error",
    payload: {
      requestId,
      requestType: requestTypeOf(scrubbed.type),
      error: "Agent not found",
      code: "agent_not_found",
    },
  };
}

/** The request a reply's name stands for: `x.response`, `x_response` and `x/y/response`. */
function requestTypeOf(replyType: string): string {
  return replyType.replace(/([._])response$/, "$1request").replace(/\/response$/, "");
}
