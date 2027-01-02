import { memo, useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { useChatFindTitleAction } from "@/agent-stream/chat-find/reach";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useIsCompactFormFactor } from "@/constants/layout";
import { BackToBoardButton, useCameFromBoard } from "@/control-board/back-to-board-button";
import { usePointerCapabilities } from "@/hooks/pointer-capabilities";
import { useHostRefusalHeaderAction } from "@/hosts/host-refusal-sheet";
import { BackToNeedsYouButton, useCameFromNeedsYou } from "@/needs-you/back-to-needs-you";
import type {
  WorkspaceCompactHeaderActions,
  WorkspaceCompactHeaderTabs,
} from "@/screens/workspace/adaptive-workspace-chrome";
import {
  CompactWorkspaceHeader,
  MobileWorkspaceTabSwitcher,
  MobileWorkspaceTabSwitcherTrigger,
  type OverflowableHeaderAction,
} from "@/screens/workspace/compact-workspace-header";
import {
  useKeyedSheetOpenState,
  WorkspaceHeaderMenuDesktop,
  WorkspaceHeaderMenuMobileContent,
  WorkspaceHeaderMenuMobileShell,
  type SoleChat,
} from "@/screens/workspace/workspace-header-menu";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import type { SpendMenuChat } from "@/spend/chat-spend-menu-items";
import { usePanelStore } from "@/stores/panel-store";
import { useVerticalBarUse } from "@/window-layout";
import { useWorkspaceRef, useWorkspaceScreenModel } from "@/workspace/context";
import type { WorkspaceRef } from "@/workspace/ref";
import type { WorkspaceScreenModel } from "@/workspace/screen-model";
import { useCanReopenClosedWorkspaceTab } from "@/workspace-tabs/close";
import type { WorkspaceHeaderFields } from "./header-fields";
import {
  useHeaderActiveChat,
  useHeaderChatTerminalToggle,
  useHeaderMenuActionsForWorkspace,
  useHeaderProjectRow,
  useHeaderScriptsForWorkspace,
  useWorkspaceScriptsNeedAttention,
} from "./use-header-bindings";

export interface WorkspaceCompactHeaderProps {
  /** `"full"` mounts only the unfolded-landscape vertical bar actions, for layouts showing the full header. */
  headerVariant: "compact" | "full";
  isFocused: boolean;
  fields: WorkspaceHeaderFields;
  /** The focused pane's tab: its chat gets the menus' chat rows and the terminal drawer toggle. */
  activeTab: WorkspaceTabDescriptor | null;
  /** The presented pane's tabs, or `null` above a split, whose panes keep their tab rails. */
  paneTabs: WorkspaceCompactHeaderTabs | null;
  liveTerminalIds: readonly string[];
  explorerAction: OverflowableHeaderAction | null;
  inDesktopTitlebar: boolean;
  showWorkspaceSetup: boolean;
  onOpenSetupTab: () => void;
  onReloadAgent: (agentId: string) => Promise<void> | void;
}

interface CompactHeaderMobileMenuProps {
  workspace: WorkspaceRef;
  model: WorkspaceScreenModel;
  pane?: WorkspaceCompactHeaderActions["pane"];
  currentBranchName: string | null;
  showWorkspaceSetup: boolean;
  onOpenSetupTab: () => void;
  liveTerminalIds: readonly string[];
  activeChat: SpendMenuChat | null;
  soleChat: SoleChat | null;
  onReloadAgent: (agentId: string) => Promise<void> | void;
}

function CompactHeaderMobileMenuContent({
  workspace,
  model,
  pane,
  currentBranchName,
  showWorkspaceSetup,
  onOpenSetupTab,
  liveTerminalIds,
  activeChat,
  soleChat,
  onReloadAgent,
  onDismissed,
}: CompactHeaderMobileMenuProps & { onDismissed: () => void }) {
  const { commands } = model;
  const isFocusModeEnabled = usePanelStore((state) => state.desktop.focusModeEnabled);
  const toggleFocusMode = usePanelStore((state) => state.toggleFocusMode);
  const menuActions = useHeaderMenuActionsForWorkspace({
    workspace,
    model,
    currentBranchName,
    showWorkspaceSetup,
    onOpenSetupTab,
  });
  const canReopenClosedTab = useCanReopenClosedWorkspaceTab(workspace.key);
  const scripts = useHeaderScriptsForWorkspace({ workspace, model, liveTerminalIds });
  return (
    <WorkspaceHeaderMenuMobileContent
      {...menuActions}
      pane={pane}
      onExitFocusMode={isFocusModeEnabled ? toggleFocusMode : undefined}
      workspace={workspace}
      scripts={scripts}
      showCreateBrowserTab={commands.create.isBrowserSupported()}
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
      onDismissed={onDismissed}
    />
  );
}

const CompactHeaderMobileMenu = memo(function CompactHeaderMobileMenu(
  props: CompactHeaderMobileMenuProps,
) {
  const needsAttention = useWorkspaceScriptsNeedAttention(
    props.workspace.serverId,
    props.workspace.workspaceId,
  );
  const renderContent = useCallback(
    (onDismissed: () => void) => (
      <CompactHeaderMobileMenuContent {...props} onDismissed={onDismissed} />
    ),
    [props],
  );
  return (
    <WorkspaceHeaderMenuMobileShell
      workspaceKey={props.workspace.key}
      needsAttention={needsAttention}
      renderContent={renderContent}
    />
  );
});

const CompactHeaderDesktopMenu = memo(function CompactHeaderDesktopMenu({
  workspace,
  model,
  currentBranchName,
  showWorkspaceSetup,
  onOpenSetupTab,
  activeChat,
}: {
  workspace: WorkspaceRef;
  model: WorkspaceScreenModel;
  currentBranchName: string | null;
  showWorkspaceSetup: boolean;
  onOpenSetupTab: () => void;
  activeChat: SpendMenuChat | null;
}) {
  const menuActions = useHeaderMenuActionsForWorkspace({
    workspace,
    model,
    currentBranchName,
    showWorkspaceSetup,
    onOpenSetupTab,
  });
  return (
    <WorkspaceHeaderMenuDesktop workspace={workspace} {...menuActions} activeChat={activeChat} />
  );
});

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
 * The compact header of the enclosing workspace. Its action slots can render in `VerticalBarSlot`,
 * through a portal that drops the workspace providers: pass them everything they need.
 */
export const WorkspaceCompactHeader = memo(function WorkspaceCompactHeader({
  headerVariant,
  isFocused,
  fields,
  activeTab,
  paneTabs,
  liveTerminalIds,
  explorerAction,
  inDesktopTitlebar,
  showWorkspaceSetup,
  onOpenSetupTab,
  onReloadAgent,
}: WorkspaceCompactHeaderProps) {
  const { t } = useTranslation();
  const workspace = useWorkspaceRef();
  const { serverId, workspaceId } = workspace;
  const model = useWorkspaceScreenModel();
  const { commands, dialogs } = model;
  const hostNotice = useHostRefusalHeaderAction(serverId);
  const isCompact = useIsCompactFormFactor();
  const isCompactHeader = headerVariant === "compact";
  const activeChat = useHeaderActiveChat(activeTab);
  const titleAction = useChatFindTitleAction(activeChat);
  const chatTerminal = useHeaderChatTerminalToggle(activeTab, isCompact);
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
  // Keying by workspace + headerVariant closes an open phone switcher when unfolding to the full
  // header (where the tab strip replaces the trigger and its anchor unmounts), while preserving
  // open state across compact <-> wide transitions that keep headerVariant === "compact".
  const {
    open: tabSwitcherOpen,
    setOpen: setTabSwitcherOpen,
    mounted: tabSwitcherMounted,
    release: releaseTabSwitcher,
  } = useKeyedSheetOpenState(`${workspace.key}:${headerVariant}`);
  const tabSwitcherAnchorRef = useRef<View>(null);
  const openTabSwitcher = useCallback(() => setTabSwitcherOpen(true), [setTabSwitcherOpen]);
  const subtitle = useHeaderProjectRow(fields, activeChat?.agentId ?? null);
  const pane = paneTabs?.actions.pane;
  const tabs = paneTabs?.tabs;
  const tabCount = tabs?.length ?? 0;
  const actionsInBar = useVerticalBarUse("center") !== "nothing";
  const soleChat = useMemo(
    () => (isCompact && !actionsInBar && tabs ? getSoleChat(tabs) : null),
    [actionsInBar, isCompact, tabs],
  );
  // An open list keeps its button until it closes.
  const showsTabSwitcher =
    isCompactHeader && paneTabs !== null && (soleChat === null || tabSwitcherOpen);

  const tabSwitcher = useMemo<OverflowableHeaderAction | null>(
    () =>
      showsTabSwitcher
        ? {
            trigger: (
              <MobileWorkspaceTabSwitcherTrigger
                tabCount={tabCount}
                open={tabSwitcherOpen}
                onOpen={openTabSwitcher}
                anchorRef={tabSwitcherAnchorRef}
              />
            ),
            overflowMenuItem: (
              <DropdownMenuItem testID="workspace-bar-overflow-tabs" onSelect={openTabSwitcher}>
                {t("workspace.tabs.switcher.title")}
              </DropdownMenuItem>
            ),
          }
        : null,
    [openTabSwitcher, showsTabSwitcher, t, tabCount, tabSwitcherOpen],
  );
  const mobileMenu = useMemo(
    () =>
      isCompactHeader ? (
        <CompactHeaderMobileMenu
          workspace={workspace}
          model={model}
          pane={pane}
          currentBranchName={fields.currentBranchName}
          showWorkspaceSetup={showWorkspaceSetup}
          onOpenSetupTab={onOpenSetupTab}
          liveTerminalIds={liveTerminalIds}
          activeChat={activeChat}
          soleChat={soleChat}
          onReloadAgent={onReloadAgent}
        />
      ) : null,
    [
      activeChat,
      fields.currentBranchName,
      isCompactHeader,
      liveTerminalIds,
      model,
      onOpenSetupTab,
      onReloadAgent,
      pane,
      showWorkspaceSetup,
      soleChat,
      workspace,
    ],
  );
  const desktopMenu = useMemo(
    () =>
      isCompactHeader ? null : (
        <CompactHeaderDesktopMenu
          workspace={workspace}
          model={model}
          currentBranchName={fields.currentBranchName}
          showWorkspaceSetup={showWorkspaceSetup}
          onOpenSetupTab={onOpenSetupTab}
          activeChat={activeChat}
        />
      ),
    [
      activeChat,
      fields.currentBranchName,
      isCompactHeader,
      model,
      onOpenSetupTab,
      showWorkspaceSetup,
      workspace,
    ],
  );

  return (
    <>
      <CompactWorkspaceHeader
        headerVariant={headerVariant}
        isFocused={isFocused}
        isLoading={fields.isLoading}
        title={fields.title}
        subtitle={subtitle}
        titleAction={titleAction}
        leading={backTakesMenu ? back : null}
        backBesideMenu={backTakesMenu ? null : back}
        inDesktopTitlebar={inDesktopTitlebar}
        hostNotice={hostNotice}
        tabSwitcher={tabSwitcher}
        chatTerminal={chatTerminal}
        mobileMenu={mobileMenu}
        desktopMenu={desktopMenu}
        explorerAction={explorerAction}
      />
      {isCompactHeader && paneTabs && tabSwitcherMounted ? (
        <MobileWorkspaceTabSwitcher
          paneId={pane?.id}
          tabs={paneTabs.tabs}
          activeTabKey={paneTabs.activeTabKey}
          workspace={workspace}
          onSelectSwitcherTab={commands.tabs.reveal}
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
          open={tabSwitcherOpen}
          onOpenChange={setTabSwitcherOpen}
          onDismissed={releaseTabSwitcher}
          anchorRef={tabSwitcherAnchorRef}
        />
      ) : null}
    </>
  );
});
