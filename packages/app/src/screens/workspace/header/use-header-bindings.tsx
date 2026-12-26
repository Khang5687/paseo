// What the full and compact headers both bind from the enclosing workspace.
import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSpendMenuChat, type SpendMenuChat } from "@/spend/chat-spend-menu-items";
import { ChatTerminalDrawerToggle } from "@/terminal-drawer/header-toggle";
import { useWorkspaceScriptActions } from "@/screens/workspace/scripts";
import type { WorkspaceHeaderWorkspaceActions } from "@/screens/workspace/workspace-header-menu";
import { WorkspaceHeaderProjectRow } from "@/screens/workspace/workspace-header-project-row";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import {
  getWorkspaceDirectory,
  getWorkspaceScripts,
} from "@/screens/workspace/workspace-selectors";
import { useWorkspace } from "@/stores/session-store-hooks";
import { useWorkspaceRef, useWorkspaceScreenModel } from "@/workspace/context";
import type { WorkspaceHeaderFields } from "./header-fields";

/** The workspace actions both header menus list. */
export function useHeaderMenuActions({
  currentBranchName,
  showWorkspaceSetup,
  onOpenSetupTab,
}: {
  currentBranchName: string | null;
  showWorkspaceSetup: boolean;
  onOpenSetupTab: () => void;
}): WorkspaceHeaderWorkspaceActions {
  const { serverId, workspaceId } = useWorkspaceRef();
  const { commands, dialogs } = useWorkspaceScreenModel();
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const workspaceDirectory = getWorkspaceDirectory(useWorkspace(serverId, workspaceId));
  const canImport = Boolean(client && isConnected && workspaceDirectory);
  return useMemo(
    () => ({
      currentBranchName,
      showWorkspaceSetup,
      importAgentDisabled: !canImport,
      copyPathDisabled: !workspaceDirectory,
      onOpenImportSheet: dialogs.openImportSheet,
      onCopyWorkspacePath: commands.copy.workspacePath,
      onCopyBranchName: commands.copy.branchName,
      onOpenSetupTab,
      onRenameTab: dialogs.openRenameTab,
    }),
    [
      currentBranchName,
      showWorkspaceSetup,
      canImport,
      workspaceDirectory,
      dialogs,
      commands,
      onOpenSetupTab,
    ],
  );
}

/** The chat in the focused tab: both header menus act on it, and the project row shows its hidden mark. */
export function useHeaderActiveChat(
  activeTab: WorkspaceTabDescriptor | null,
): SpendMenuChat | null {
  const { serverId } = useWorkspaceRef();
  return useSpendMenuChat(serverId, activeTab);
}

/** The project row under both headers' titles. */
export function useHeaderProjectRow(
  { subtitle, isSubtitleDistinct }: WorkspaceHeaderFields,
  activeAgentId: string | null,
) {
  const { serverId } = useWorkspaceRef();
  return useMemo(
    () => (
      <WorkspaceHeaderProjectRow
        subtitle={subtitle}
        isSubtitleDistinct={isSubtitleDistinct}
        serverId={serverId}
        activeAgentId={activeAgentId}
      />
    ),
    [subtitle, isSubtitleDistinct, serverId, activeAgentId],
  );
}

/** The terminal drawer toggle of the focused tab's chat; nothing when the focused tab is not a chat. */
export function useHeaderChatTerminalToggle(
  activeTab: WorkspaceTabDescriptor | null,
  mobile: boolean,
): ReactNode {
  const { serverId, workspaceId } = useWorkspaceRef();
  const agentId = activeTab?.target.kind === "agent" ? activeTab.target.agentId : null;
  return useMemo(
    () =>
      agentId ? (
        <ChatTerminalDrawerToggle
          serverId={serverId}
          workspaceId={workspaceId}
          agentId={agentId}
          mobile={mobile}
        />
      ) : null,
    [agentId, mobile, serverId, workspaceId],
  );
}

/** What a header's scripts surface binds to: the full header's button or the compact menu's page. */
export function useHeaderScripts(liveTerminalIds: readonly string[]) {
  const { serverId, workspaceId } = useWorkspaceRef();
  const { commands, scripts } = useWorkspaceScreenModel();
  const operationsState = useSyncExternalStore(scripts.subscribe, scripts.getSnapshot);
  const client = useHostRuntimeClient(serverId);
  const actions = useWorkspaceScriptActions({
    operations: scripts,
    operationsState,
    client,
    serverId,
  });
  const workspaceScripts = getWorkspaceScripts(useWorkspace(serverId, workspaceId));
  return useMemo(
    () => ({
      actions,
      scripts: workspaceScripts,
      liveTerminalIds,
      onViewTerminal: scripts.viewTerminal,
      onOpenUrlInBrowserTab: commands.create.browserUrl,
    }),
    [actions, workspaceScripts, liveTerminalIds, scripts, commands],
  );
}
