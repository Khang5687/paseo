import { useCreateFlowStore, type PendingCreateAttempt } from "@/stores/create-flow-store";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import type { StatusDotBucket } from "@/utils/status-dot-color";
import { hostStillAsks, type WorkspaceAgentActivity } from "@/utils/workspace-agent-activity";
import { resolveWorkspaceMapKeyByIdentity } from "@/utils/workspace-identity";

interface EffectiveWorkspaceStatus {
  status: WorkspaceDescriptor["status"];
  enteredAt: Date | null;
  /** It asks you, and only wants commands run. */
  commandsOnly: boolean;
}

/**
 * The status every surface shows for a workspace: its row, its project's mark and count, Needs
 * you, the board, the dock badge, the browser tab's icon. Read it from here, never from `workspace.status`.
 *
 * A chat's own open question wins over the host's word for the workspace, which travels apart from
 * the chat's and can be late. Once the chats are answered, an older `needs_input` counts no more.
 */
export function deriveEffectiveWorkspaceStatus(input: {
  serverId: string;
  workspace: WorkspaceDescriptor;
  pendingCreateAttempts?: Record<string, PendingCreateAttempt>;
  workspaceAgentActivity?: ReadonlyMap<string, WorkspaceAgentActivity>;
}): EffectiveWorkspaceStatus {
  const { workspace } = input;
  const activity = input.workspaceAgentActivity?.get(workspace.id);
  if (hostStillAsks(workspace)) {
    return {
      status: "needs_input",
      enteredAt: workspace.statusEnteredAt,
      commandsOnly: workspace.commandsOnly === true && !asksMoreThanCommands(activity),
    };
  }
  if (activity?.status === "needs_input") {
    return {
      status: "needs_input",
      enteredAt: activity.enteredAt,
      commandsOnly: activity.commandsOnly === true,
    };
  }
  // A needs_input that got here has been answered; the chats say what goes on now.
  const answered = workspace.status === "needs_input";
  if (workspace.status !== "done" && !answered) {
    return {
      status: workspace.status,
      enteredAt: workspace.statusEnteredAt,
      commandsOnly: false,
    };
  }

  const pendingStartedAt = getPendingInitialAgentCreateStartedAt({
    serverId: input.serverId,
    workspaceId: workspace.id,
    pendingCreateAttempts: input.pendingCreateAttempts,
  });
  if (pendingStartedAt) {
    return { status: "running", enteredAt: pendingStartedAt, commandsOnly: false };
  }

  if (activity && (activity.status !== "done" || answered)) {
    return { status: activity.status, enteredAt: activity.enteredAt, commandsOnly: false };
  }

  return { status: "done", enteredAt: workspace.statusEnteredAt, commandsOnly: false };
}

function asksMoreThanCommands(activity: WorkspaceAgentActivity | undefined): boolean {
  return activity?.status === "needs_input" && activity.commandsOnly !== true;
}

function getPendingInitialAgentCreateStartedAt(input: {
  serverId: string;
  workspaceId: string;
  pendingCreateAttempts: Record<string, PendingCreateAttempt> | undefined;
}): Date | null {
  let latestStartedAt: Date | null = null;
  for (const pending of Object.values(input.pendingCreateAttempts ?? {})) {
    if (pending.serverId !== input.serverId) continue;
    if (pending.workspaceId !== input.workspaceId) continue;
    if (pending.lifecycle === "abandoned") continue;
    const startedAt = new Date(pending.timestamp);
    if (!latestStartedAt || startedAt > latestStartedAt) {
      latestStartedAt = startedAt;
    }
  }
  return latestStartedAt;
}

/** The workspace's status. For its mark read `useWorkspaceDotBucket`, which tells commands apart. */
export function useWorkspaceStatus(serverId: string, workspaceId: string) {
  return useEffectiveWorkspaceStatus(serverId, workspaceId, (effective) => effective.status);
}

/** What the workspace's mark paints, the same as on its sidebar row. */
export function useWorkspaceDotBucket(
  serverId: string,
  workspaceId: string,
): StatusDotBucket | null {
  return useEffectiveWorkspaceStatus(serverId, workspaceId, (effective) =>
    effective.commandsOnly ? "needs_command" : effective.status,
  );
}

function useEffectiveWorkspaceStatus<T extends string>(
  serverId: string,
  workspaceId: string,
  select: (effective: EffectiveWorkspaceStatus) => T,
): T | null {
  const pendingCreateAttempts = useCreateFlowStore((state) => state.pendingByDraftId);
  return useSessionStore((state) => {
    const session = state.sessions[serverId];
    if (!session) return null;
    const key = resolveWorkspaceMapKeyByIdentity({ workspaces: session.workspaces, workspaceId });
    const workspace = key ? session.workspaces.get(key) : null;
    if (!workspace) return null;
    return select(
      deriveEffectiveWorkspaceStatus({
        serverId,
        workspace,
        pendingCreateAttempts,
        workspaceAgentActivity: session.workspaceAgentActivity,
      }),
    );
  });
}
