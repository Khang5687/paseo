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

/** Labels as an agent sees them: a hidden parent's link is cut. */
export function visibleLabels(
  labels: Record<string, string>,
  view: AgentView,
): Record<string, string> {
  const parent = labels[PARENT_AGENT_ID_LABEL]?.trim();
  if (!parent || !view.hides(parent)) return labels;
  const { [PARENT_AGENT_ID_LABEL]: _parent, [PARENT_SERVER_ID_LABEL]: _server, ...rest } = labels;
  return rest;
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

const AGENT_ID_KEYS = ["id", "agentId", "targetAgentId"] as const;
const LINK_KEYS = ["parentAgentId"] as const;

// Entries hold the chat as `agent`, a synced collection its record as `value`, a heartbeat the chat
// it prompts as `target`.
const WRAPPER_KEYS = ["agent", "value", "target"] as const;

/** A list item about a hidden chat: it names one directly, or wraps one. */
function namesHiddenAgent(value: unknown, view: AgentView): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const named = AGENT_ID_KEYS.some((key) => {
    const id = key in value ? value[key as keyof typeof value] : undefined;
    return typeof id === "string" && view.hides(id);
  });
  return (
    named ||
    WRAPPER_KEYS.some(
      (key) => key in value && namesHiddenAgent(value[key as keyof typeof value], view),
    )
  );
}

const NO_RELAY_SENDER = {};

/**
 * Removes hidden chats from a structured result: list items that name one are dropped, links to
 * one (parent labels, `parentAgentId`) are cut, and an owner relay (`ownerRelay` on a message)
 * loses the chat behind it, even one shown to agents since. Returns `value` itself when nothing
 * changed, and shares every unchanged part: session delivery authorizes a message by object
 * identity, so a second pass over a scrubbed message must hand back the same object.
 */
export function scrubHiddenAgents(value: unknown, view: AgentView): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const out: unknown[] = [];
    for (const item of value) {
      if (namesHiddenAgent(item, view)) {
        changed = true;
        continue;
      }
      const scrubbed = scrubHiddenAgents(item, view);
      if (scrubbed !== item) changed = true;
      out.push(scrubbed);
    }
    return changed ? out : value;
  }
  if (!value || typeof value !== "object") return value;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (
      (LINK_KEYS as readonly string[]).includes(key) &&
      typeof child === "string" &&
      view.hides(child)
    ) {
      changed = true;
      continue;
    }
    const scrubbed = scrubField(key, child, view);
    if (scrubbed !== child) changed = true;
    out[key] = scrubbed;
  }
  return changed ? out : value;
}

function scrubField(key: string, child: unknown, view: AgentView): unknown {
  if (key === "ownerRelay" && child && typeof child === "object")
    return "agentId" in child ? NO_RELAY_SENDER : child;
  if (key === "labels" && isStringRecord(child)) return visibleLabels(child, view);
  if (key.endsWith("AgentIds") && Array.isArray(child)) return withoutHiddenIds(child, view);
  return scrubHiddenAgents(child, view);
}

/** An id list (`archivedAgentIds`...) without hidden chats' ids. */
function withoutHiddenIds(ids: unknown[], view: AgentView): unknown[] {
  const kept = ids.filter((id) => typeof id !== "string" || !view.hides(id));
  return kept.length === ids.length ? ids : kept;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === "string")
  );
}
