import { isNewWorkspacePageFocused } from "@/navigation/workspace-route-navigation";
import {
  navigateToWorkspace,
  registerBeforeNavigateToWorkspaceListener,
} from "@/stores/navigation-active-workspace-store";

interface LeftWorkspace {
  serverId: string;
  workspaceId: string;
}

/** The workspace the last archive took off the screen, until the user opens another one. */
let left: (LeftWorkspace & { stopListening: () => void }) | null = null;

function forgetLeftWorkspace(): void {
  left?.stopListening();
  left = null;
}

/** Call when an archive sends the user from this workspace to the New workspace page. */
export function rememberLeftWorkspace(workspace: LeftWorkspace): void {
  forgetLeftWorkspace();
  left = {
    serverId: workspace.serverId,
    workspaceId: workspace.workspaceId,
    stopListening: registerBeforeNavigateToWorkspaceListener(forgetLeftWorkspace),
  };
}

/** Undo puts the user back where the archive took him from, unless he went elsewhere since. */
export function returnToRestoredWorkspace(restored: LeftWorkspace): void {
  if (left?.serverId !== restored.serverId || left.workspaceId !== restored.workspaceId) return;
  const { serverId, workspaceId } = left;
  forgetLeftWorkspace();
  if (isNewWorkspacePageFocused()) navigateToWorkspace({ serverId, workspaceId });
}
