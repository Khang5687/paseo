import type { SessionState, WorkspaceDescriptor } from "@/stores/session-store";
import { deriveEffectiveWorkspaceStatus } from "@/workspace-status";
import { memoizeOnSessionMaps } from "./memoize-on-session-maps";

export type DesktopBadgeWorkspaceStatus = WorkspaceDescriptor["status"];

type WorkspaceStatusSession = Pick<SessionState, "workspaces" | "workspaceAgentActivity">;

interface WorkspaceStatusSource {
  sessions: Record<string, WorkspaceStatusSession | undefined>;
}

export function isWorkspaceActionableForDesktopBadge(status: DesktopBadgeWorkspaceStatus): boolean {
  return status === "attention" || status === "needs_input" || status === "failed";
}

/**
 * The macOS dock badge only needs a count, so count here instead of materialising every
 * workspace status and comparing the whole list on every store write.
 */
export interface DockBadgeOptions {
  /** Count background workspaces too, as the sidebar shows them while Show background is on. */
  showBackground?: boolean;
}

export function selectMacDockBadgeCount(
  state: WorkspaceStatusSource,
  options: DockBadgeOptions = {},
): number | undefined {
  let actionableCount = 0;
  for (const [serverId, session] of Object.entries(state.sessions)) {
    if (!session) continue;
    for (const workspace of session.workspaces.values()) {
      // A hidden background workspace would leave the badge pointing at nothing in the sidebar.
      if (workspace.background && !options.showBackground) continue;
      const { status } = deriveEffectiveWorkspaceStatus({
        serverId,
        workspace,
        workspaceAgentActivity: session.workspaceAgentActivity,
      });
      if (isWorkspaceActionableForDesktopBadge(status)) actionableCount += 1;
    }
  }
  return actionableCount > 0 ? actionableCount : undefined;
}

/** A session-store selector for the dock badge count that recounts only when a workspace or its chats' state changes. */
export function createMacDockBadgeCountSelector(
  options: DockBadgeOptions = {},
): (state: WorkspaceStatusSource) => number | undefined {
  return memoizeOnSessionMaps<WorkspaceStatusSession, WorkspaceStatusSource, number | undefined>(
    (session) => [session.workspaces, session.workspaceAgentActivity],
    (state) => selectMacDockBadgeCount(state, options),
  );
}
