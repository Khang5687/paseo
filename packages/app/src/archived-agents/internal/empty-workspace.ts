import { useMemo } from "react";
import type { Agent } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import type { ArchivedAgent } from "./fetch";
import { ARCHIVED_AGENTS_MENU_LIMIT } from "./menu";
import { useArchivedAgents, type WorkspaceRef } from "./use-archived-agents";

/**
 * Whether the workspace holds an agent the user can still reach from the sidebar: not archived and
 * not a hidden background agent. Archiving the workspace's last one leaves it with none.
 */
export function workspaceHasLiveAgent(
  agents: Iterable<Pick<Agent, "workspaceId" | "archivedAt" | "background">>,
  workspaceId: string,
): boolean {
  for (const agent of agents) {
    if (agent.workspaceId === workspaceId && !agent.archivedAt && !agent.background) return true;
  }
  return false;
}

export interface EmptyWorkspaceArchivedAgents {
  /** The latest few, latest archive first. Empty while the workspace still has a live agent. */
  agents: ArchivedAgent[];
  /** The workspace archived more than the list shows; Show all reaches the rest. */
  hasMore: boolean;
}

const NONE: EmptyWorkspaceArchivedAgents = { agents: [], hasMore: false };

/**
 * The archived agents to list on a workspace's empty screen. Only a workspace whose agents are all
 * archived lists them, so a workspace that still has a live agent asks the host for nothing.
 */
export function useEmptyWorkspaceArchivedAgents(
  workspace: WorkspaceRef | null,
): EmptyWorkspaceArchivedAgents {
  const allArchived = useSessionStore((state) => {
    if (!workspace) return false;
    const session = state.sessions[workspace.serverId];
    if (!session?.hasHydratedAgents) return false;
    return !workspaceHasLiveAgent(session.agents.values(), workspace.workspaceId);
  });
  const list = useArchivedAgents({
    workspace,
    query: "",
    pageSize: ARCHIVED_AGENTS_MENU_LIMIT,
    enabled: allArchived,
  });
  const { agents, hasMore } = list;
  return useMemo(
    () => (allArchived && agents.length > 0 ? { agents, hasMore } : NONE),
    [agents, allArchived, hasMore],
  );
}
