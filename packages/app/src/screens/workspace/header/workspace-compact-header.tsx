import { memo, useCallback, useMemo, type ReactNode } from "react";
import { useChatFindTitleAction } from "@/agent-stream/chat-find/reach";
import { useIsCompactFormFactor } from "@/constants/layout";
import { BackToBoardButton, useCameFromBoard } from "@/control-board/back-to-board-button";
import { usePointerCapabilities } from "@/hooks/pointer-capabilities";
import { HostRefusalHeaderButton } from "@/hosts/host-refusal-sheet";
import { BackToNeedsYouButton, useCameFromNeedsYou } from "@/needs-you/back-to-needs-you";
import type { WorkspaceCompactHeaderTabs } from "@/screens/workspace/adaptive-workspace-chrome";
import {
  CompactWorkspaceHeader,
  MobileWorkspaceTabSwitcher,
  WorkspaceWindowActions,
} from "@/screens/workspace/compact-workspace-header";
import {
  WorkspaceHeaderMenuMobile,
  type SoleChat,
} from "@/screens/workspace/workspace-header-menu";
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
function getSoleChat(tabs: readonly WorkspaceTabDescriptor[]): SoleChat | null {
  if (tabs.length !== 1) return null;
  const { tabId, target } = tabs[0];
  return target.kind === "agent" ? { tabId, target } : null;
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
  // On a phone Back takes the menu button's place, which leaves the title its room; a swipe opens
  // the sidebar there. A mouse cannot swipe, and a wide window keeps its own button in that place.
  const { finePointer } = usePointerCapabilities();
  const backTakesMenu = isCompact && !finePointer;
  const back = useMemo(() => {
    if (cameFromNeedsYou) {
      return <BackToNeedsYouButton serverId={serverId} workspaceId={workspaceId} />;
    }
    if (cameFromBoard) return <BackToBoardButton serverId={serverId} workspaceId={workspaceId} />;
    return null;
  }, [cameFromBoard, cameFromNeedsYou, serverId, workspaceId]);
  const backBesideMenu = headerVariant === "compact" && !backTakesMenu ? back : null;
  const hostNotice = useMemo(
    () => (
      <>
        {backBesideMenu}
        <HostRefusalHeaderButton serverId={serverId} />
      </>
    ),
    [backBesideMenu, serverId],
  );
  const actionsInBar = resolveWorkspaceActionPlacement(useWindowLayout()) === "vertical-bar";
  const tabs = paneTabs?.tabs;
  const soleChat = useMemo(
    () => (isCompact && !actionsInBar && tabs ? getSoleChat(tabs) : null),
    [actionsInBar, isCompact, tabs],
  );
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
          hasNothingToSwitch={soleChat !== null}
        />
      ) : null,
    [paneTabs, soleChat, workspace, commands, dialogs, createTerminalDisabled, onReloadAgent],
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
        soleChat={soleChat}
        onReloadAgent={onReloadAgent}
        onCopyResumeCommand={commands.copy.resumeCommand}
        onCloseTab={commands.tabs.close}
        onCreateBrowser={commands.create.browser}
        activeChat={activeChat}
      />
    ),
    [
      activeChat,
      soleChat,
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
      leading={backTakesMenu ? back : null}
      inDesktopTitlebar={inDesktopTitlebar}
      hostNotice={hostNotice}
      tabSwitcher={tabSwitcher}
      menu={menu}
      explorerAction={actions}
      renderWindowActions={renderWindowActions}
    />
  );
});
