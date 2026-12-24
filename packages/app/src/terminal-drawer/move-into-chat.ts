import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { queryClient } from "@/data/query-client";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import {
  buildTerminalsQueryKey,
  setTerminalOwnerInPayload,
  type ListTerminalsPayload,
} from "@/screens/workspace/terminals/state";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { useSessionStore } from "@/stores/session-store";
import { selectWorkspaceDirectory } from "@/stores/session-store-hooks/selectors";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import type { WorkspaceRef } from "@/workspace/ref";
import { pickChatForTerminal } from "./pick-chat";
import { revealChatDrawerTerminal } from "./reveal";
import { useTerminalDrawerStore } from "./store";

export interface MoveIntoChatAction {
  label: string;
  onSelect: () => void;
}

/** Puts a terminal tab into its chat's drawer; null for a tab that cannot go there. */
export function useMoveIntoChat(
  workspace: WorkspaceRef,
  tab: WorkspaceTabDescriptor,
): MoveIntoChatAction | null {
  const { t } = useTranslation();
  const toast = useToast();
  const { serverId, workspaceId, key: workspaceKey } = workspace;
  const client = useHostRuntimeClient(serverId);
  const { tabId } = tab;
  const terminalId = tab.target.kind === "terminal" ? tab.target.terminalId : null;
  const poppedFrom = useTerminalDrawerStore((state) =>
    terminalId ? state.poppedFrom[terminalId] : undefined,
  );
  const agentId = useSessionStore((state) => {
    const session = state.sessions[serverId];
    if (!terminalId || session?.serverInfo?.features?.chatTerminals !== true) return null;
    return pickChatForTerminal({ agents: session.agents, workspaceId, poppedFrom });
  });

  const move = useCallback(async () => {
    if (!terminalId || !agentId) return;
    const result = await client
      ?.setTerminalOwner({ terminalId, ownerAgentId: agentId })
      .catch((error) => {
        console.error("Unable to move the terminal into its chat", error);
        return null;
      });
    if (!result?.success) {
      toast.error(t("terminalDrawer.moveIntoChatFailed"));
      return;
    }
    const directory = selectWorkspaceDirectory(useSessionStore.getState(), serverId, workspaceId);
    queryClient.setQueryData<ListTerminalsPayload>(
      buildTerminalsQueryKey(serverId, directory, workspaceId),
      setTerminalOwnerInPayload(terminalId, agentId),
    );
    // The store's own close: the screen's would end the shell with its tab.
    const layout = useWorkspaceLayoutStore.getState();
    layout.closeTab(workspaceKey, tabId);
    layout.openTab({ workspaceKey, target: { kind: "agent", agentId }, intent: "reveal" });
    revealChatDrawerTerminal({ serverId, workspaceId, agentId, terminalId });
  }, [agentId, client, serverId, t, tabId, terminalId, toast, workspaceId, workspaceKey]);

  return useMemo(
    () =>
      agentId ? { label: t("terminalDrawer.moveIntoChat"), onSelect: () => void move() } : null,
    [agentId, move, t],
  );
}
