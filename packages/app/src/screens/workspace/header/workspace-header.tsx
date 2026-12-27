import { Fragment, memo, useMemo, type ReactNode } from "react";
import { useChatFindTitleAction } from "@/agent-stream/chat-find/reach";
import { SidebarMenuToggle } from "@/components/headers/sidebar-menu-toggle";
import { useIsCompactFormFactor } from "@/constants/layout";
import { BackToBoardButton } from "@/control-board/back-to-board-button";
import { WorkspaceActions as WorkspaceGitActions } from "@/git/workspace-actions";
import { HostRefusalHeaderButton } from "@/hosts/host-refusal-sheet";
import { VisitHistoryButtons } from "@/navigation/visit-history/buttons";
import { PluginHeaderButtons } from "@/plugins";
import { useAgentTaskUrl } from "@/screens/workspace/agent-task-link";
import { AgentTaskLinkButton } from "@/screens/workspace/agent-task-link-button";
import { WorkspaceScriptsButton } from "@/screens/workspace/scripts";
import { WorkspaceHeaderMenuDesktop } from "@/screens/workspace/workspace-header-menu";
import { getWorkspaceDirectory } from "@/screens/workspace/workspace-selectors";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { useCenterChromeLayout } from "@/shell-layout/provider";
import { usePanelStore } from "@/stores/panel-store";
import { useWorkspace } from "@/stores/session-store-hooks";
import { useWorkspaceRef } from "@/workspace/context";
import type { WorkspaceFileLocation } from "@/workspace/file-open";
import { WorkspaceOpenInEditorButton } from "@/workspace/open-in-editor/button";
import type { WorkspaceHeaderFields } from "./header-fields";
import {
  useHeaderActiveChat,
  useHeaderChatTerminalToggle,
  useHeaderMenuActions,
  useHeaderProjectRow,
  useHeaderScripts,
} from "./use-header-bindings";
import { WorkspaceHeaderBar } from "./workspace-header-bar";

export interface WorkspaceHeaderProps {
  fields: WorkspaceHeaderFields;
  /** The focused pane's tab. Open in editor opens its file. */
  activeTab: WorkspaceTabDescriptor | null;
  liveTerminalIds: readonly string[];
  explorerAction: ReactNode;
  showWorkspaceSetup: boolean;
  onOpenSetupTab: () => void;
}

/** The full header of the enclosing workspace. Focus mode hides it, except on compact. */
export const WorkspaceHeader = memo(function WorkspaceHeader({
  fields,
  activeTab,
  liveTerminalIds,
  explorerAction,
  showWorkspaceSetup,
  onOpenSetupTab,
}: WorkspaceHeaderProps) {
  const workspace = useWorkspaceRef();
  const { serverId, workspaceId } = workspace;
  const isCompact = useIsCompactFormFactor();
  const isFocusModeEnabled = usePanelStore((state) => state.desktop.focusModeEnabled);
  const actionsInBar = useCenterChromeLayout().actionsPlacement === "vertical-bar";
  const descriptor = useWorkspace(serverId, workspaceId);
  const workspaceDirectory = getWorkspaceDirectory(descriptor);
  const activeFile = useActiveFileLocation(activeTab);
  const menuActions = useHeaderMenuActions({
    currentBranchName: fields.currentBranchName,
    showWorkspaceSetup,
    onOpenSetupTab,
  });
  const scripts = useHeaderScripts(liveTerminalIds);
  const activeChat = useHeaderActiveChat(activeTab);
  const titleAction = useChatFindTitleAction(activeChat);
  const agentTaskUrl = useAgentTaskUrl(serverId, activeTab);
  const chatTerminalToggle = useHeaderChatTerminalToggle(activeTab, isCompact);
  const subtitle = useHeaderProjectRow(fields, activeChat?.agentId ?? null);
  const menu = useMemo(
    () =>
      actionsInBar ? null : (
        <WorkspaceHeaderMenuDesktop
          key={workspace.key}
          workspace={workspace}
          {...menuActions}
          activeChat={activeChat}
        />
      ),
    [actionsInBar, workspace, menuActions, activeChat],
  );
  const leading = useMemo(
    () => (
      <>
        <SidebarMenuToggle />
        <VisitHistoryButtons />
        <BackToBoardButton serverId={serverId} workspaceId={workspaceId} />
      </>
    ),
    [serverId, workspaceId],
  );
  const trailing = useMemo(
    () => (
      // Its menus and pending actions belong to the workspace they were opened from.
      <Fragment key={workspace.key}>
        {agentTaskUrl ? <AgentTaskLinkButton url={agentTaskUrl} /> : null}
        {actionsInBar ? null : <HostRefusalHeaderButton serverId={serverId} />}
        <PluginHeaderButtons serverId={serverId} workspaceId={workspaceId} />
        {scripts.scripts.length > 0 ? <WorkspaceScriptsButton {...scripts} hideLabels /> : null}
        {workspaceDirectory ? (
          <>
            <WorkspaceOpenInEditorButton
              serverId={serverId}
              cwd={workspaceDirectory}
              projectId={descriptor?.projectId ?? null}
              activeFile={activeFile}
              hideLabels
            />
            <WorkspaceGitActions
              serverId={serverId}
              workspaceId={workspaceId}
              cwd={workspaceDirectory}
            />
            {chatTerminalToggle}
            {actionsInBar ? null : explorerAction}
          </>
        ) : null}
      </Fragment>
    ),
    [
      workspace.key,
      agentTaskUrl,
      chatTerminalToggle,
      actionsInBar,
      serverId,
      workspaceId,
      descriptor,
      scripts,
      workspaceDirectory,
      activeFile,
      explorerAction,
    ],
  );

  if (isFocusModeEnabled && !isCompact) {
    return null;
  }

  return (
    <WorkspaceHeaderBar
      isLoading={fields.isLoading}
      title={fields.title}
      subtitle={subtitle}
      titleAction={titleAction}
      leading={leading}
      menu={menu}
      trailing={trailing}
    />
  );
});

function useActiveFileLocation(tab: WorkspaceTabDescriptor | null): WorkspaceFileLocation | null {
  const target = tab?.target.kind === "file" ? tab.target : null;
  const path = target?.path ?? null;
  const lineStart = target?.lineStart;
  const lineEnd = target?.lineEnd;
  return useMemo(
    () => (path === null ? null : { path, lineStart, lineEnd }),
    [path, lineStart, lineEnd],
  );
}
