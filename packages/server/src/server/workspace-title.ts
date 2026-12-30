import type { PersistedWorkspaceRecord } from "./workspace-registry.js";

/**
 * The workspace with its new title. A name the user gave the workspace stays until he gives it
 * another or clears it; without one, the title follows the name of the workspace's one chat.
 */
export function withWorkspaceTitle(
  workspace: PersistedWorkspaceRecord,
  change: { title: string | null; followsChat: boolean; updatedAt: string },
): PersistedWorkspaceRecord {
  if (change.followsChat && workspace.titleSetByUser) return workspace;
  const title = change.title?.trim() || null;
  return {
    ...workspace,
    title,
    titleSetByUser: !change.followsChat && title !== null,
    updatedAt: change.updatedAt,
  };
}
