/** A workspace by identity. The project strip remembers one per project. */
export interface ProjectLastChat {
  serverId: string;
  workspaceId: string;
}

interface ProjectWorkspaces {
  viewKey: string;
  workspaces: readonly ProjectLastChat[];
}

function sameWorkspace(a: ProjectLastChat, b: ProjectLastChat): boolean {
  return a.serverId === b.serverId && a.workspaceId === b.workspaceId;
}

/** The project that holds the workspace, or null while no loaded project lists it. */
export function findProjectForWorkspace(
  projects: readonly ProjectWorkspaces[],
  workspace: ProjectLastChat,
): string | null {
  for (const project of projects) {
    if (project.workspaces.some((candidate) => sameWorkspace(candidate, workspace))) {
      return project.viewKey;
    }
  }
  return null;
}

/**
 * The remembered workspace, while the project still lists it. A workspace that was archived or
 * moved out of the project is no longer a place to go back to.
 */
export function resolveProjectLastChat(
  project: ProjectWorkspaces,
  remembered: ProjectLastChat | undefined,
): ProjectLastChat | null {
  if (!remembered) return null;
  return project.workspaces.some((workspace) => sameWorkspace(workspace, remembered))
    ? { serverId: remembered.serverId, workspaceId: remembered.workspaceId }
    : null;
}

/**
 * Workspace keys of the chats last open in the projects shown. Grouped by project, each group keeps
 * its own; grouped any other way, only the one project picked with a chip has a "last open" row.
 * The project of the chat open now is left out: a folded group already leads with the open row.
 */
export function lastOpenWorkspaceKeys(input: {
  byProject: Readonly<Record<string, ProjectLastChat>>;
  projectViewKeys: readonly string[];
  groupedByProject: boolean;
  openProjectViewKey: string | null;
}): ReadonlySet<string> {
  const keys = new Set<string>();
  if (!input.groupedByProject && input.projectViewKeys.length !== 1) return keys;
  for (const viewKey of input.projectViewKeys) {
    const chat = input.byProject[viewKey];
    if (chat && viewKey !== input.openProjectViewKey)
      keys.add(`${chat.serverId}:${chat.workspaceId}`);
  }
  return keys;
}
