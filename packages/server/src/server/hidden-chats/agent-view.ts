import { createHash } from "node:crypto";
import {
  getParentAgentIdFromLabels,
  PARENT_AGENT_ID_LABEL,
  PARENT_SERVER_ID_LABEL,
} from "@getpaseo/protocol/agent-labels";
import type { AgentStorage } from "../agent/agent-storage.js";

/**
 * What agents may see (docs/hidden-chats.md). A hidden chat is out of sight of every agent:
 * its id answers "not found", lists leave it out, and its links to parent and subagents are cut.
 * Hiding is a filter over unchanged records, so showing the chat again restores all of it.
 */
export interface AgentView {
  /** True when an agent looking through this view must not see `agentId`. */
  hides(agentId: string): boolean;
}

/** The owner's own clients see every chat. */
export const OWNER_VIEW: AgentView = { hides: () => false };

/**
 * The view of one agent (`viewerAgentId`), or of an agent-facing client that names none (an
 * agent shell's CLI, agent-home's scripts, MCP Server clients). A hidden chat still sees itself,
 * and a hidden viewer sees its hidden parent and hidden subagents (a hidden chat's subagents
 * start hidden), so a hidden family keeps working. A visible parent never sees a hidden child.
 */
export function createAgentView(
  storage: Pick<AgentStorage, "isHiddenFromAgents" | "peekLabels">,
  viewerAgentId?: string | null,
): AgentView {
  return {
    hides: (agentId) => {
      if (agentId === viewerAgentId || !storage.isHiddenFromAgents(agentId)) return false;
      if (!viewerAgentId || !storage.isHiddenFromAgents(viewerAgentId)) return true;
      return (
        getParentAgentIdFromLabels(storage.peekLabels(agentId)) !== viewerAgentId &&
        getParentAgentIdFromLabels(storage.peekLabels(viewerAgentId)) !== agentId
      );
    },
  };
}

/**
 * What another host calls a hidden chat that asks an agent there (ask_agent). That host keeps the
 * thread under a caller id, so the name must stay the same between asks, and it must not lead back
 * to the chat.
 */
export function hiddenAskerAlias(agentId: string): string {
  return createHash("sha256").update(`hidden-asker:${agentId}`).digest("hex").slice(0, 32);
}

/** Labels as an agent sees them: without those that name a hidden chat, a hidden parent above all. */
export function visibleLabels(
  labels: Record<string, string>,
  view: AgentView,
): Record<string, string> {
  if (!mayNeedScrub(labels, view)) return labels;
  const entries = Object.entries(labels);
  const kept = entries.filter(([key, value]) => !isHiddenId(key, view) && !isHiddenId(value, view));
  if (kept.length === entries.length) return labels;
  const visible = Object.fromEntries(kept);
  if (!(PARENT_AGENT_ID_LABEL in visible)) delete visible[PARENT_SERVER_ID_LABEL];
  return visible;
}

/** An agent payload as an agent sees it: no link to a hidden parent. */
export function withVisibleLinks<T extends { labels?: Record<string, string> }>(
  agent: T,
  view: AgentView,
): T {
  if (!agent.labels) return agent;
  const labels = visibleLabels(agent.labels, view);
  return labels === agent.labels ? agent : { ...agent, labels };
}

const AGENT_ID_KEYS = ["id", "agentId", "targetAgentId", "authorAgentId"] as const;

// Entries hold the chat as `agent`, a synced collection its record as `value`, a heartbeat the chat
// it prompts as `target`, a note the chat it sits on as `anchor`.
const WRAPPER_KEYS = ["agent", "value", "target", "anchor"] as const;

/** A list item about a hidden chat: it names one directly, or wraps one. */
function namesHiddenAgent(value: unknown, view: AgentView): boolean {
  if (!isPlainObject(value)) return false;
  return (
    AGENT_ID_KEYS.some((key) => isHiddenId(value[key], view)) ||
    WRAPPER_KEYS.some((key) => namesHiddenAgent(value[key], view))
  );
}

const NO_RELAY_SENDER = {};

/** What becomes of a field that holds a hidden chat's id. */
export type HiddenIdRule = (key: string, inContent: boolean) => "keep" | "cut" | "null";

const CUT_PARENT_LINK: HiddenIdRule = (key) => (key === "parentAgentId" ? "cut" : "keep");

// What a chat wrote or did, and the last chat a schedule started. An id in it is a mention, not what
// the message is about.
const CONTENT_KEYS: ReadonlySet<string> = new Set([
  "item",
  "input",
  "detail",
  "metadata",
  "lastRun",
]);

/**
 * Removes hidden chats from a structured result: list items that name one are dropped, links to
 * one (labels, and by default `parentAgentId`) are cut, a message one sent before it was hidden
 * loses its sender, and an owner relay (`ownerRelay` on a message) loses the chat behind it, even
 * one shown to agents since. `rule` says what happens to every other field that holds a hidden id.
 * Returns `value` itself when nothing changed, and shares every unchanged part: session delivery
 * authorizes a message by object identity, so a second pass over a scrubbed message must hand back
 * the same object.
 */
export function scrubHiddenAgents(
  value: unknown,
  view: AgentView,
  rule: HiddenIdRule = CUT_PARENT_LINK,
  inContent = false,
): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const out: unknown[] = [];
    for (const item of value) {
      if (isHiddenId(item, view) || namesHiddenAgent(item, view)) {
        changed = true;
        continue;
      }
      const scrubbed = scrubHiddenAgents(item, view, rule, inContent);
      if (scrubbed !== item) changed = true;
      out.push(scrubbed);
    }
    return changed ? out : value;
  }
  if (!isPlainObject(value)) return value;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const scrubbed = isHiddenId(key, view)
      ? undefined
      : scrubField(key, child, view, rule, inContent);
    if (scrubbed !== child) changed = true;
    if (scrubbed !== undefined || child === undefined) out[key] = scrubbed;
  }
  return changed ? out : value;
}

/** The field as an agent sees it; `undefined` leaves it out. */
function scrubField(
  key: string,
  child: unknown,
  view: AgentView,
  rule: HiddenIdRule,
  inContent: boolean,
): unknown {
  if (isHiddenId(child, view)) {
    const action = rule(key, inContent);
    if (action === "keep") return child;
    return action === "null" ? null : undefined;
  }
  if (key === "ownerRelay" && isPlainObject(child))
    return "agentId" in child ? NO_RELAY_SENDER : child;
  if (key === "labels" && isStringRecord(child)) return visibleLabels(child, view);
  // The chat a note waits for. The note is about the chat it sits on.
  if (key === "wait" && namesHiddenAgent(child, view)) return null;
  const visible = key === "sender" ? withoutHiddenSender(child, view) : child;
  return scrubHiddenAgents(visible, view, rule, inContent || CONTENT_KEYS.has(key));
}

/** Who sent a message, without a chat hidden since. Its id is a required field. */
function withoutHiddenSender(sender: unknown, view: AgentView): unknown {
  if (!isPlainObject(sender)) return sender;
  const idKey = ["id", "agentId"].find((key) => isHiddenId(sender[key], view));
  if (!idKey) return sender;
  const { title: _title, serverId: _serverId, ...rest } = sender;
  return { ...rest, [idKey]: "unknown" };
}

/** The hidden chat a value names, under any name and at any depth. */
export function findHiddenId(value: unknown, view: AgentView): string | null {
  if (isHiddenId(value, view)) return value.trim();
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findHiddenId(item, view);
      if (found) return found;
    }
    return null;
  }
  if (!isPlainObject(value)) return null;
  for (const [key, child] of Object.entries(value)) {
    const found = findHiddenId(key, view) ?? findHiddenId(child, view);
    if (found) return found;
  }
  return null;
}

/**
 * Whether `scrubHiddenAgents` could change `value`: it holds a hidden id or an owner relay. Most
 * messages hold neither, and this one walk copies nothing.
 */
export function mayNeedScrub(value: unknown, view: AgentView): boolean {
  if (typeof value === "string") return isHiddenId(value, view);
  if (Array.isArray(value)) {
    for (const item of value) if (mayNeedScrub(item, view)) return true;
    return false;
  }
  if (!isPlainObject(value)) return false;
  for (const key in value) {
    if (key === "ownerRelay" || isHiddenId(key, view) || mayNeedScrub(value[key], view))
      return true;
  }
  return false;
}

/** No id is longer, so a message's text is never trimmed or looked up. */
const MAX_ID_LENGTH = 128;

function isHiddenId(value: unknown, view: AgentView): value is string {
  return typeof value === "string" && value.length <= MAX_ID_LENGTH && view.hides(value.trim());
}

/** An object whose fields can hold ids. Bytes are objects too, with a field for every byte. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    !!value && typeof value === "object" && !Array.isArray(value) && !ArrayBuffer.isView(value)
  );
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isPlainObject(value) && Object.values(value).every((entry) => typeof entry === "string");
}
