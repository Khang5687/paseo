import { memo, useCallback, useMemo, type ReactNode } from "react";
import { useChatFindTitleAction } from "@/agent-stream/chat-find/reach";
import { useIsCompactFormFactor } from "@/constants/layout";
import { BackToBoardButton, useCameFromBoard } from "@/control-board/back-to-board-button";
import { HostRefusalHeaderButton } from "@/hosts/host-refusal-sheet";
import { BackToNeedsYouButton, useCameFromNeedsYou } from "@/needs-you/back-to-needs-you";
import type { WorkspaceCompactHeaderTabs } from "@/screens/workspace/adaptive-workspace-chrome";
import {
  CompactWorkspaceHeader,
  MobileWorkspaceTabSwitcher,
  WorkspaceWindowActions,
} from "@/screens/workspace/compact-workspace-header";
import { WorkspaceHeaderMenuMobile } from "@/screens/workspace/workspace-header-menu";
import { resolveWorkspaceActionPlacement, useWindowLayout } from "@/window-layout";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { usePanelStore } from "@/stores/panel-store";
import { useWorkspaceRef, useWorkspaceScreenModel } from "@/workspace/context";
import { useCanReopenClosedWorkspaceTab } from "@/workspace-tabs/close";
import type { WorkspaceHeaderFields } from "./header-fields";
import {
  useHeaderActiveChat,
  useHeaderChatTerminalToggle,
  useHeaderMenuActions,
  useHeaderProjectRow,
  useHeaderScripts,
} from "./use-header-bindings";

export interface WorkspaceCompactHeaderProps {
  /** `"full"` draws only the window actions, for layouts showing the full header. */
  headerVariant: "compact" | "full";
  isFocused: boolean;
  fields: WorkspaceHeaderFields;
  /** The focused pane's tab: its chat gets the menus' chat rows and the terminal drawer toggle. */
  activeTab: WorkspaceTabDescriptor | null;
  /** The presented pane's tabs, or `null` above a split, whose panes keep their tab rails. */
  paneTabs: WorkspaceCompactHeaderTabs | null;
  liveTerminalIds: readonly string[];
  createTerminalDisabled: boolean;
  explorerAction: ReactNode;
  inDesktopTitlebar: boolean;
  showWorkspaceSetup: boolean;
  onOpenSetupTab: () => void;
  onReloadAgent: (agentId: string) => Promise<void> | void;
}

/**
 * The chat of a workspace with only that tab. There is nothing to switch to then, so a phone gives
 * the tab switcher's place to the title, and the ⋯ menu offers what the switcher did.
 */
function getSoleChatId(tabs: readonly WorkspaceTabDescriptor[]): string | null {
  const target = tabs.length === 1 ? tabs[0].target : null;
  return target?.kind === "agent" ? target.agentId : null;
}

/**
 * The compact header of the enclosing workspace. Its action slots can render in the window bar,
 * through a portal that drops the workspace providers: pass them everything they need.
 */
export const WorkspaceCompactHeader = memo(function WorkspaceCompactHeader({
  headerVariant,
  isFocused,
  fields,
  activeTab,
  paneTabs,
  liveTerminalIds,
  createTerminalDisabled,
  explorerAction,
  inDesktopTitlebar,
  showWorkspaceSetup,
  onOpenSetupTab,
  onReloadAgent,
}: WorkspaceCompactHeaderProps) {
  const workspace = useWorkspaceRef();
  const { serverId, workspaceId } = workspace;
  const { commands, dialogs } = useWorkspaceScreenModel();
  const isCompact = useIsCompactFormFactor();
  const isFocusModeEnabled = usePanelStore((state) => state.desktop.focusModeEnabled);
  const toggleFocusMode = usePanelStore((state) => state.toggleFocusMode);
  const menuActions = useHeaderMenuActions({
    currentBranchName: fields.currentBranchName,
    showWorkspaceSetup,
    onOpenSetupTab,
  });
  const canReopenClosedTab = useCanReopenClosedWorkspaceTab(workspace.key);
  const scripts = useHeaderScripts(liveTerminalIds);
  const renderWindowActions = useCallback(
    (actions: ReactNode) => (
      <WorkspaceWindowActions isFocused={isFocused} isCompact={isCompact}>
        {actions}
      </WorkspaceWindowActions>
    ),
    [isFocused, isCompact],
  );

  const activeChat = useHeaderActiveChat(activeTab);
  const titleAction = useChatFindTitleAction(activeChat);
  const chatTerminalToggle = useHeaderChatTerminalToggle(activeTab, isCompact);
  const actions = useMemo(
    () => (
      <>
        {chatTerminalToggle}
        {explorerAction}
      </>
    ),
    [chatTerminalToggle, explorerAction],
  );
  const subtitle = useHeaderProjectRow(fields, activeChat?.agentId ?? null);
  const cameFromNeedsYou = useCameFromNeedsYou(workspace);
  const cameFromBoard = useCameFromBoard(serverId, workspaceId);
  // Beside the menu button it would leave the title a few letters. A swipe still opens the sidebar.
  let leading: ReactNode;
  if (cameFromNeedsYou) {
    leading = <BackToNeedsYouButton serverId={serverId} workspaceId={workspaceId} />;
  } else if (cameFromBoard) {
    leading = <BackToBoardButton serverId={serverId} workspaceId={workspaceId} />;
  }
  const hostNotice = useMemo(() => <HostRefusalHeaderButton serverId={serverId} />, [serverId]);
  const actionsInBar = resolveWorkspaceActionPlacement(useWindowLayout()) === "vertical-bar";
  const soleChatId = isCompact && !actionsInBar && paneTabs ? getSoleChatId(paneTabs.tabs) : null;
  const tabSwitcher = useMemo(
    () =>
      paneTabs ? (
        <MobileWorkspaceTabSwitcher
          paneId={paneTabs.actions.pane?.id}
          tabs={paneTabs.tabs}
          activeTabKey={paneTabs.activeTabKey}
          workspace={workspace}
          onSelectSwitcherTab={commands.tabs.reveal}
          createTerminalDisabled={createTerminalDisabled}
          onCreateDraftTab={commands.create.draft}
          onCreateTerminal={commands.create.terminal}
          onCopyResumeCommand={commands.copy.resumeCommand}
          onCopyAgentId={commands.copy.agentId}
          onCopyTerminalId={commands.copy.terminalId}
          onReloadAgent={onReloadAgent}
          onRenameTab={dialogs.openRenameTab}
          onCloseTab={commands.tabs.close}
          onCloseTabsAbove={paneTabs.actions.closeAbove}
          onCloseTabsBelow={paneTabs.actions.closeBelow}
          onCloseOtherTabs={paneTabs.actions.closeOthers}
          hasNothingToSwitch={soleChatId !== null}
        />
      ) : null,
    [paneTabs, soleChatId, workspace, commands, dialogs, createTerminalDisabled, onReloadAgent],
  );
  const showCreateBrowserTab = commands.create.isBrowserSupported();
  const menu = useMemo(
    () => (
      <WorkspaceHeaderMenuMobile
        {...menuActions}
        pane={paneTabs?.actions.pane}
        onExitFocusMode={isFocusModeEnabled ? toggleFocusMode : undefined}
        workspace={workspace}
        scripts={scripts}
        showCreateBrowserTab={showCreateBrowserTab}
        createTerminalDisabled={createTerminalDisabled}
        canReopenClosedTab={canReopenClosedTab}
        onReopenClosedTab={commands.tabs.reopenClosed}
        onCreateTerminal={commands.create.terminal}
        onCreateDraft={commands.create.draft}
        soleChatId={soleChatId}
        onReloadAgent={onReloadAgent}
        onCopyResumeCommand={commands.copy.resumeCommand}
        onCreateBrowser={commands.create.browser}
        activeChat={activeChat}
      />
    ),
    [
      activeChat,
      soleChatId,
      onReloadAgent,
      menuActions,
      paneTabs?.actions.pane,
      isFocusModeEnabled,
      toggleFocusMode,
      workspace,
      scripts,
      showCreateBrowserTab,
      createTerminalDisabled,
      canReopenClosedTab,
      commands,
    ],
  );

  return (
    <CompactWorkspaceHeader
      headerVariant={headerVariant}
      isLoading={fields.isLoading}
      title={fields.title}
      subtitle={subtitle}
      titleAction={titleAction}
      leading={leading}
      inDesktopTitlebar={inDesktopTitlebar}
      hostNotice={hostNotice}
      tabSwitcher={tabSwitcher}
      menu={menu}
      explorerAction={actions}
      renderWindowActions={renderWindowActions}
    />
  );
});
