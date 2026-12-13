import { useCallback, useMemo } from "react";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";
import { i18n } from "@/i18n/i18next";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { markWorkspaceUnread } from "@/workspace/mark-unread";

export interface WorkspaceReadStateController {
  hasClearableAttention: boolean;
  canMarkUnread: boolean;
  clearAttention: () => Promise<void>;
  markUnread: () => Promise<void>;
}

export function resolveWorkspaceReadStateFlags({
  statusBucket,
  supportsMarkUnread,
  hasUnseenAgent = false,
}: {
  statusBucket: SidebarStateBucket;
  supportsMarkUnread: boolean;
  /** Fork: a subagent's finished turn nobody opened yet; Mark as read clears it too. */
  hasUnseenAgent?: boolean;
}): {
  hasClearableAttention: boolean;
  canMarkUnread: boolean;
} {
  return {
    hasClearableAttention:
      statusBucket === "attention" || statusBucket === "failed" || hasUnseenAgent,
    canMarkUnread: supportsMarkUnread && statusBucket === "done",
  };
}

export function useWorkspaceReadState({
  serverId,
  workspaceId,
  statusBucket,
}: {
  serverId: string;
  workspaceId: string;
  statusBucket: SidebarStateBucket;
}): WorkspaceReadStateController {
  const supportsMarkUnread = useHostFeature(serverId, "workspaceMarkUnread");
  const hasUnseenAgent = useSessionStore(
    (state) =>
      state.sessions[serverId]?.workspaceAgentActivity.get(workspaceId)?.hasUnseenAgent === true,
  );
  const { hasClearableAttention, canMarkUnread } = resolveWorkspaceReadStateFlags({
    statusBucket,
    supportsMarkUnread,
    hasUnseenAgent,
  });

  const clearAttention = useCallback(async () => {
    if (!hasClearableAttention) {
      return;
    }
    const client = getHostRuntimeStore().getClient(serverId);
    if (!client) {
      throw new Error(i18n.t("workspace.terminal.hostDisconnected"));
    }
    await client.clearWorkspaceAttention(workspaceId);
  }, [hasClearableAttention, serverId, workspaceId]);

  const markUnread = useCallback(async () => {
    if (!canMarkUnread) {
      return;
    }
    await markWorkspaceUnread(serverId, workspaceId);
  }, [canMarkUnread, serverId, workspaceId]);

  return useMemo(
    () => ({ hasClearableAttention, canMarkUnread, clearAttention, markUnread }),
    [canMarkUnread, clearAttention, hasClearableAttention, markUnread],
  );
}
