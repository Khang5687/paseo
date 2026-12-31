import type { Agent, SessionState } from "@/stores/session-store";
import { deriveEffectiveWorkspaceStatus } from "@/workspace-status";
import { memoizeOnSessionMaps } from "./memoize-on-session-maps";

export type FaviconStatus = "none" | "running" | "attention";

type FaviconSession = Pick<SessionState, "agents" | "workspaces" | "workspaceAgentActivity">;

interface FaviconSource {
  sessions: Record<string, FaviconSession | undefined>;
}

/**
 * A workspace that asks the owner something wins over any chat that runs, as it does on its row and
 * in the dock badge.
 *
 * The favicon is the only always-mounted consumer of the whole agent directory, so derive its
 * three states here instead of building the aggregated agent list: the list allocates a
 * projection per agent, deep-compares it and sorts every agent on the host on each update.
 */
export interface FaviconStatusOptions {
  /** Count agents in background workspaces too, as the sidebar shows them while Show background is on. */
  showBackground?: boolean;
}

export function deriveFaviconStatus(
  state: FaviconSource,
  options: FaviconStatusOptions = {},
): FaviconStatus {
  if (someWorkspaceAsks(state, options)) return "attention";
  let hasAttention = false;
  let hasNeedsInput = false;
  for (const session of Object.values(state.sessions)) {
    if (!session) continue;
    for (const agent of session.agents.values()) {
      if (agent.background || agent.archivedAt) continue;
      if (!options.showBackground && isInBackgroundWorkspace(agent, session)) continue;
      if (agent.status === "running") return "running";
      // On hold: it asks the owner for nothing until it is resumed (docs/pause.md).
      if (agent.pausedBy) continue;
      if (agent.requiresAttention) hasAttention = true;
      if (agent.pendingPermissions.length > 0) hasNeedsInput = true;
    }
  }
  return hasAttention || hasNeedsInput ? "attention" : "none";
}

function someWorkspaceAsks(state: FaviconSource, options: FaviconStatusOptions): boolean {
  for (const [serverId, session] of Object.entries(state.sessions)) {
    if (!session) continue;
    const { workspaces, workspaceAgentActivity } = session;
    for (const workspace of workspaces.values()) {
      if (workspace.background && !options.showBackground) continue;
      const input = { serverId, workspace, workspaceAgentActivity };
      if (deriveEffectiveWorkspaceStatus(input).status === "needs_input") return true;
    }
  }
  return false;
}

function isInBackgroundWorkspace(agent: Agent, session: FaviconSession): boolean {
  return agent.workspaceId ? session.workspaces.get(agent.workspaceId)?.background === true : false;
}

/** A session-store selector for the favicon status that rescans only when an agent or workspace changes. */
export function createFaviconStatusSelector(
  options: FaviconStatusOptions = {},
): (state: FaviconSource) => FaviconStatus {
  return memoizeOnSessionMaps<FaviconSession, FaviconSource, FaviconStatus>(
    (session) => [session.agents, session.workspaces, session.workspaceAgentActivity],
    (state) => deriveFaviconStatus(state, options),
  );
}
