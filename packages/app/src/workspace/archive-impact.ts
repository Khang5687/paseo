import { hasOpenAgentTab } from "@getpaseo/protocol/agent-labels";
import { countedBackgroundWork } from "@getpaseo/protocol/agent-state-bucket";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { countRunningProviderSubagents } from "@/subagents/provider-store";
import { normalizeWorkspaceOpaqueId } from "@/utils/workspace-identity";

type WorkspaceImpactEntry = Pick<WorkspaceDescriptor, "id" | "projectId" | "archivingAt">;

type AgentImpactEntry = Pick<Agent, "id" | "workspaceId" | "status" | "turn" | "archivedAt">;

type AgentWorkEntry = Pick<Agent, "id" | "status" | "turn" | "backgroundWork">;

type AgentCascadeEntry = AgentWorkEntry &
  Pick<Agent, "workspaceId" | "archivedAt" | "parentAgentId" | "labels">;

export interface ArchiveImpactSession {
  workspaces: ReadonlyMap<string, WorkspaceImpactEntry>;
  agents: ReadonlyMap<string, AgentImpactEntry>;
}

export type ArchiveImpactSessions = Record<string, ArchiveImpactSession | undefined>;

export interface WorkspaceArchiveImpact {
  activeAgentCount: number;
  runningAgentCount: number;
}

/** The work that ends when the user archives or rewinds a chat. */
export interface StoppedWork {
  runningAgentCount: number;
  backgroundJobCount: number;
}

export interface ProjectRemoveImpact {
  workspaceCount: number;
  activeAgentCount: number;
  runningAgentCount: number;
}

export interface ProjectImpactTarget {
  serverId: string;
  projectId: string;
}

function isAgentTurnActive(agent: Pick<AgentImpactEntry, "status" | "turn">): boolean {
  if (agent.turn) {
    return agent.turn.phase !== "idle";
  }
  return agent.status === "running";
}

/**
 * What the chat itself has under way. Its provider may list the same subagent as background work
 * and as a provider subagent, so the larger of the two counts, not their sum.
 */
export function summarizeAgentWork(
  agent: AgentWorkEntry,
  runningProviderSubagentCount: number,
): StoppedWork {
  return {
    runningAgentCount: isAgentTurnActive(agent) ? 1 : 0,
    backgroundJobCount: Math.max(
      countedBackgroundWork(agent.backgroundWork),
      runningProviderSubagentCount,
    ),
  };
}

/**
 * What archiving these chats stops, over the subagents the daemon archives with them. It keeps a
 * subagent that lives in another workspace or is open in a tab (`shouldDetachFromArchivedParent`
 * in the daemon). A tab closed in the same step no longer keeps its subagent: name those in
 * `closingTabAgentIds`.
 */
export function summarizeAgentArchiveImpact(input: {
  agents: ReadonlyMap<string, AgentCascadeEntry>;
  agentIds: readonly string[];
  closingTabAgentIds?: ReadonlySet<string>;
  countProviderSubagents: (agentId: string) => number;
}): StoppedWork {
  const { agents, closingTabAgentIds, countProviderSubagents } = input;
  const childrenByParentId = new Map<string, AgentCascadeEntry[]>();
  for (const agent of agents.values()) {
    if (!agent.parentAgentId || agent.archivedAt != null) continue;
    const siblings = childrenByParentId.get(agent.parentAgentId);
    if (siblings) siblings.push(agent);
    else childrenByParentId.set(agent.parentAgentId, [agent]);
  }

  const total: StoppedWork = { runningAgentCount: 0, backgroundJobCount: 0 };
  const seen = new Set<string>();
  const queue = [...input.agentIds];
  for (let agentId = queue.pop(); agentId !== undefined; agentId = queue.pop()) {
    const agent = agents.get(agentId);
    if (!agent || agent.archivedAt != null || seen.has(agentId)) continue;
    seen.add(agentId);
    const work = summarizeAgentWork(agent, countProviderSubagents(agentId));
    total.runningAgentCount += work.runningAgentCount;
    total.backgroundJobCount += work.backgroundJobCount;

    const workspaceId = normalizeWorkspaceOpaqueId(agent.workspaceId);
    for (const child of childrenByParentId.get(agentId) ?? []) {
      const childWorkspaceId = normalizeWorkspaceOpaqueId(child.workspaceId);
      if (workspaceId && childWorkspaceId && workspaceId !== childWorkspaceId) continue;
      if (hasOpenAgentTab(child.labels) && !closingTabAgentIds?.has(child.id)) continue;
      queue.push(child.id);
    }
  }
  return total;
}

export function getCurrentAgentArchiveImpact(input: {
  serverId: string;
  agentIds: readonly string[];
  closingTabAgentIds?: ReadonlySet<string>;
}): StoppedWork {
  const session = useSessionStore.getState().sessions[input.serverId];
  return summarizeAgentArchiveImpact({
    // A chat opened by its link may be known only by its details.
    agents: new Map([...(session?.agentDetails ?? []), ...(session?.agents ?? [])]),
    agentIds: input.agentIds,
    closingTabAgentIds: input.closingTabAgentIds,
    countProviderSubagents: (agentId) => countRunningProviderSubagents(input.serverId, agentId),
  });
}

/**
 * Counts all live non-archived agents and mid-turn running agents in a single workspace from
 * client-synced session state.
 */
export function summarizeWorkspaceArchiveImpact(
  sessions: ArchiveImpactSessions,
  target: { serverId: string; workspaceId: string },
): WorkspaceArchiveImpact {
  const session = sessions[target.serverId];
  const targetWorkspaceId = normalizeWorkspaceOpaqueId(target.workspaceId);
  if (!session || !targetWorkspaceId) {
    return { activeAgentCount: 0, runningAgentCount: 0 };
  }

  let activeAgentCount = 0;
  let runningAgentCount = 0;

  for (const agent of session.agents.values()) {
    if (agent.archivedAt != null) continue;
    if (normalizeWorkspaceOpaqueId(agent.workspaceId) !== targetWorkspaceId) continue;
    activeAgentCount += 1;
    if (isAgentTurnActive(agent)) {
      runningAgentCount += 1;
    }
  }

  return { activeAgentCount, runningAgentCount };
}

export function getCurrentWorkspaceArchiveImpact(target: {
  serverId: string;
  workspaceId: string;
}): WorkspaceArchiveImpact {
  return summarizeWorkspaceArchiveImpact(useSessionStore.getState().sessions, target);
}

/**
 * Counts active workspaces, active agents, and mid-turn running agents across all hosts
 * participating in a project removal.
 */
export function summarizeProjectRemoveImpact(
  sessions: ArchiveImpactSessions,
  hosts: readonly ProjectImpactTarget[],
): ProjectRemoveImpact {
  const projectIdsByServer = new Map<string, Set<string>>();
  for (const host of hosts) {
    let projectIds = projectIdsByServer.get(host.serverId);
    if (!projectIds) {
      projectIds = new Set();
      projectIdsByServer.set(host.serverId, projectIds);
    }
    projectIds.add(host.projectId);
  }

  let workspaceCount = 0;
  let activeAgentCount = 0;
  let runningAgentCount = 0;

  for (const [serverId, projectIds] of projectIdsByServer) {
    const session = sessions[serverId];
    if (!session) continue;

    const matchedWorkspaceIds = new Set<string>();
    for (const workspace of session.workspaces.values()) {
      if (workspace.archivingAt != null || workspace.projectId === null) continue;
      if (!projectIds.has(workspace.projectId)) continue;
      const workspaceId = normalizeWorkspaceOpaqueId(workspace.id);
      if (workspaceId) {
        matchedWorkspaceIds.add(workspaceId);
      }
    }

    if (matchedWorkspaceIds.size === 0) continue;
    workspaceCount += matchedWorkspaceIds.size;

    for (const agent of session.agents.values()) {
      if (agent.archivedAt != null) continue;
      const workspaceId = normalizeWorkspaceOpaqueId(agent.workspaceId);
      if (!workspaceId || !matchedWorkspaceIds.has(workspaceId)) continue;
      activeAgentCount += 1;
      if (isAgentTurnActive(agent)) {
        runningAgentCount += 1;
      }
    }
  }

  return { workspaceCount, activeAgentCount, runningAgentCount };
}

export function getCurrentProjectRemoveImpact(
  hosts: readonly ProjectImpactTarget[],
): ProjectRemoveImpact {
  return summarizeProjectRemoveImpact(useSessionStore.getState().sessions, hosts);
}
