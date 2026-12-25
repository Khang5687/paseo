import type { WorkspaceCompactHeaderActions } from "./adaptive-workspace-chrome";
import React, { useCallback, useMemo, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { useTranslation } from "react-i18next";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import Globe from "lucide-react-native/icons/globe";
import LayoutGrid from "lucide-react-native/icons/layout-grid";
import RotateCcw from "lucide-react-native/icons/rotate-ccw";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { TerminalProfile } from "@getpaseo/protocol/messages";
import { useActionRegistry } from "@/actions";
import { ChatMenuItems, type ChatMenuChat } from "@/chat-menu/chat-menu-items";
import { useChatMenuPages } from "@/chat-menu/pages";
import { useChatRename } from "@/chat-menu/rename-chat";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  type MenuPageDefinition,
} from "@/components/ui/dropdown-menu";
import {
  extraMutedIconColorMapping,
  iconButtonChromeGlyphSize,
  iconButtonChromeStyle,
  useIconButtonChromeStyle,
} from "@/components/ui/icon-button-chrome";
import { Shortcut } from "@/components/ui/shortcut";
import { TerminalProfileIcon } from "@/components/terminal-profile-icon";
import { useAgentListOverlays } from "@/shell-layout/provider";
import { useToast } from "@/contexts/toast-context";
import { useThreadRootAgentId } from "@/hooks/use-copy-agent-id";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useKeyedState } from "@/hooks/use-keyed-state";
import { useSidebarWorkspacePinController } from "@/hooks/use-sidebar-workspace-pin";
import { useWorkspaceReadState } from "@/hooks/use-workspace-read-state";
import { useShortcutKeys } from "@/keyboard";
import { useWorkspaceArchiveAction } from "@/workspace/use-workspace-archive-action";
import type { WorkspaceRef } from "@/workspace/ref";
import {
  getTerminalProfileIcon,
  resolveTerminalProfiles,
} from "@getpaseo/protocol/terminal-profiles";
import { useHostFeature } from "@/runtime/host-features";
import { useSidebarSelectionStore } from "@/sidebar-selection";
import { usePanelStore } from "@/stores/panel-store";
import { useWorkspaceFields } from "@/stores/session-store-hooks";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";
import type { Theme } from "@/styles/theme";
import {
  useWorkspaceScriptsMenuPages,
  type UseWorkspaceScriptsMenuPagesInput,
} from "@/screens/workspace/scripts";
import { usePluginWorkspaceMenu } from "@/plugins";
import type { SpendMenuChat } from "@/spend/chat-spend-menu-items";
import { useWorkspaceStatus } from "@/workspace-status";

const ThemedEllipsis = withUnistyles(Ellipsis);
const ThemedGlobe = withUnistyles(Globe);
const ThemedLayoutGrid = withUnistyles(LayoutGrid);
const ThemedRotateCcw = withUnistyles(RotateCcw);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const MENU_NEW_BROWSER_ICON = <ThemedGlobe size={16} uniProps={mutedColorMapping} />;
const MENU_REOPEN_CLOSED_ICON = <ThemedRotateCcw size={16} uniProps={mutedColorMapping} />;
const MENU_TOOLS_ICON = <ThemedLayoutGrid size={16} uniProps={mutedColorMapping} />;
const TOOLS_PAGE_ID = "workspaceHeaderTools";
const NO_LABELS: readonly string[] = [];
function WorkspaceHeaderMenuTriggerIcon() {
  return (
    <ThemedEllipsis
      size={iconButtonChromeGlyphSize("large")}
      uniProps={extraMutedIconColorMapping}
    />
  );
}

/** The ⋯ with a dot on it, for when something inside the menu needs looking at. */
function WorkspaceHeaderMenuAttentionTriggerIcon() {
  return (
    <View>
      <WorkspaceHeaderMenuTriggerIcon />
      <View style={styles.attentionDot} testID="workspace-header-menu-attention" />
    </View>
  );
}

/**
 * The compact header buttons draw at 32pt, under the 44pt touch minimum, and sit flush against
 * each other — so the slop can only grow vertically. Widening it would put two buttons' slop over
 * the same pixels, which is a worse miss than a small target.
 */
const COMPACT_HEADER_BUTTON_HIT_SLOP = { top: 8, bottom: 8 } as const;

/**
 * The workspace rows whose handlers live on the workspace screen. Both header menus pass them to
 * the one chat menu, so the two surfaces can't drift.
 */
export interface WorkspaceHeaderWorkspaceActions {
  currentBranchName: string | null;
  showWorkspaceSetup: boolean;
  importAgentDisabled: boolean;
  copyPathDisabled: boolean;
  onOpenImportSheet: () => void;
  onCopyWorkspacePath: () => void;
  onCopyBranchName: () => void;
  onOpenSetupTab: () => void;
}

interface WorkspaceHeaderChatMenuInput {
  workspace: WorkspaceRef;
  activeChat: SpendMenuChat | null;
}

interface WorkspaceHeaderChatMenu {
  /** The chat This chat acts on: the active agent tab, else the thread's chat. */
  chat: ChatMenuChat | null;
  /** The descriptor id, which can differ from the route id (use-global-workspace-pin-action.ts). */
  workspaceId: string | null;
  workspaceDirectory: string | null;
  pages: readonly MenuPageDefinition[];
  archivedAgentsTrigger: ReactElement | null;
  onRenameChat: () => void;
  /** The rename dialog; it outlives the menu, so it renders beside it. */
  renameModal: ReactNode;
}

/** What the header's chat menu needs outside its content: its pages and its rename dialog. */
function useWorkspaceHeaderChatMenu({
  workspace: { serverId, workspaceId: routeWorkspaceId },
  activeChat,
}: WorkspaceHeaderChatMenuInput): WorkspaceHeaderChatMenu {
  const fields = useWorkspaceFields(serverId, routeWorkspaceId, (workspace) => ({
    id: workspace.id,
    labels: workspace.labels ?? NO_LABELS,
    workspaceDirectory: workspace.workspaceDirectory,
  }));
  const workspaceId = fields?.id ?? null;
  const labelTarget = useMemo(
    () => (fields ? { serverId, workspaceId: fields.id, labels: fields.labels } : null),
    [fields, serverId],
  );
  const { pages, archivedAgentsTrigger } = useChatMenuPages(labelTarget);
  const threadAgentId = useThreadRootAgentId(serverId, workspaceId ?? undefined);
  const chat = useMemo(
    () => activeChat ?? (threadAgentId ? { serverId, agentId: threadAgentId } : null),
    [activeChat, serverId, threadAgentId],
  );
  const resolveChat = useCallback(() => chat, [chat]);
  const rename = useChatRename(resolveChat, "workspace-header-rename-chat-modal");
  return {
    chat,
    workspaceId,
    workspaceDirectory: fields?.workspaceDirectory ?? null,
    pages,
    archivedAgentsTrigger,
    onRenameChat: rename.begin,
    renameModal: rename.modal,
  };
}

interface WorkspaceHeaderChatMenuItemsProps extends WorkspaceHeaderWorkspaceActions {
  serverId: string;
  workspaceId: string;
  workspaceDirectory: string | null;
  chat: ChatMenuChat | null;
  onRenameChat: () => void;
  archivedAgentsTrigger: ReactElement | null;
  footer?: ReactNode;
}

function headerTestID(slug: string): string {
  return `workspace-header-${slug}`;
}

/**
 * The top bar's chat menu content. It mounts only while the menu is open, so the read state, pin
 * and archive hooks cost nothing until then.
 */
function WorkspaceHeaderChatMenuItems({
  serverId,
  workspaceId,
  workspaceDirectory,
  chat,
  onRenameChat,
  archivedAgentsTrigger,
  footer,
  currentBranchName,
  showWorkspaceSetup,
  importAgentDisabled,
  copyPathDisabled,
  onOpenImportSheet,
  onCopyWorkspacePath,
  onCopyBranchName,
  onOpenSetupTab,
}: WorkspaceHeaderChatMenuItemsProps): ReactElement {
  const { t } = useTranslation();
  const toast = useToast();
  const actions = useActionRegistry();
  const listOverlays = useAgentListOverlays();
  const workspaceKey = `${serverId}:${workspaceId}`;
  const fields = useWorkspaceFields(serverId, workspaceId, (workspace) => ({
    pinnedAt: workspace.pinnedAt ?? null,
    archiveSaveFailed:
      workspace.archiveSave?.status === "failed" && !workspace.archiveSave.handover,
  }));
  const statusBucket = useWorkspaceStatus(serverId, workspaceId);
  const { hasClearableAttention, canMarkUnread, clearAttention, markUnread } =
    useWorkspaceReadState({ serverId, workspaceId, statusBucket: statusBucket ?? "done" });
  const handleMarkAsRead = useCallback(() => {
    void clearAttention().catch((error) => {
      toast.error(error instanceof Error ? error.message : "Failed to mark workspace as read");
    });
  }, [clearAttention, toast]);
  const handleMarkAsUnread = useCallback(() => {
    void markUnread().catch((error) => {
      toast.error(error instanceof Error ? error.message : "Failed to mark workspace as unread");
    });
  }, [markUnread, toast]);

  const canPin = useHostFeature(serverId, "workspacePinning");
  const togglePin = useSidebarWorkspacePinController();
  const pinnedAt = fields?.pinnedAt ?? null;
  const pin = useMemo(
    () =>
      canPin && fields
        ? {
            pinned: pinnedAt !== null,
            onToggle: () => togglePin({ serverId, workspaceId, workspaceKey, pinnedAt }),
          }
        : null,
    [canPin, fields, pinnedAt, serverId, togglePin, workspaceId, workspaceKey],
  );

  const handleSelectChats = useCallback(() => {
    useSidebarSelectionStore.getState().enter(workspaceKey);
    usePanelStore.getState().openAgentListForLayout({ isCompact: listOverlays });
  }, [listOverlays, workspaceKey]);
  const handleRenameWorkspace = useCallback(() => {
    actions.dispatch("paseo/workspace.rename");
  }, [actions]);

  const archiveTarget = useMemo(() => ({ serverId, workspaceId }), [serverId, workspaceId]);
  const { canArchive, archive } = useWorkspaceArchiveAction(archiveTarget);
  const archiveShortcutKeys = useShortcutKeys("paseo/workspace.archive");
  const archiveLabel = fields?.archiveSaveFailed
    ? t("saveBeforeArchive.archiveNow")
    : t("sidebar.workspace.actions.archive");
  const archiveAction = useMemo(
    () => ({
      label: archiveLabel,
      disabled: !canArchive,
      shortcutKeys: archiveShortcutKeys,
      onSelect: () => {
        archive();
      },
    }),
    [archive, archiveLabel, archiveShortcutKeys, canArchive],
  );
  const copyPath = useMemo(
    () => ({ onSelect: onCopyWorkspacePath, disabled: copyPathDisabled }),
    [copyPathDisabled, onCopyWorkspacePath],
  );
  const importSession = useMemo(
    () => ({ onSelect: onOpenImportSheet, disabled: importAgentDisabled }),
    [importAgentDisabled, onOpenImportSheet],
  );
  const openInFileManager = useMemo(
    () => ({ serverId, path: workspaceDirectory }),
    [serverId, workspaceDirectory],
  );

  return (
    <ChatMenuItems
      chat={chat}
      testID={headerTestID}
      onRenameChat={onRenameChat}
      onMarkAsRead={hasClearableAttention ? handleMarkAsRead : undefined}
      onMarkAsUnread={canMarkUnread ? handleMarkAsUnread : undefined}
      pin={pin}
      labels
      onSelectChats={handleSelectChats}
      archive={archiveAction}
      copyPath={copyPath}
      openInFileManager={openInFileManager}
      onCopyBranchName={currentBranchName ? onCopyBranchName : undefined}
      onRenameWorkspace={handleRenameWorkspace}
      importSession={importSession}
      archivedAgentsTrigger={archivedAgentsTrigger}
      onShowSetup={showWorkspaceSetup ? onOpenSetupTab : undefined}
      footer={footer}
    />
  );
}

function workspaceHeaderMenuButtonStyle({
  hovered,
  pressed,
  open,
}: {
  hovered: boolean;
  pressed: boolean;
  open: boolean;
}) {
  return iconButtonChromeStyle({ size: "large", state: { hovered, pressed, open } });
}

/**
 * Wide layouts make tabs from the tab strip's `+` menu, so this one is the chat menu only: the
 * same rows as the sidebar row's menu (owner decisions Q468-Q474).
 */
export interface WorkspaceHeaderMenuDesktopProps extends WorkspaceHeaderWorkspaceActions {
  workspace: WorkspaceRef;
  /** The chat in the active tab: This chat acts on it. */
  activeChat: SpendMenuChat | null;
}

export function WorkspaceHeaderMenuDesktop({
  workspace,
  activeChat,
  ...workspaceActions
}: WorkspaceHeaderMenuDesktopProps) {
  const { t } = useTranslation();
  const chatMenu = useWorkspaceHeaderChatMenu({ workspace, activeChat });
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          testID="workspace-header-menu-trigger"
          style={workspaceHeaderMenuButtonStyle}
          accessibilityRole="button"
          accessibilityLabel={t("workspace.header.actions.workspaceActions")}
        >
          <WorkspaceHeaderMenuTriggerIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          width={260}
          testID="workspace-header-menu"
          pages={chatMenu.pages}
        >
          {chatMenu.workspaceId ? (
            <WorkspaceHeaderChatMenuItems
              {...workspaceActions}
              serverId={workspace.serverId}
              workspaceId={chatMenu.workspaceId}
              workspaceDirectory={chatMenu.workspaceDirectory}
              chat={chatMenu.chat}
              onRenameChat={chatMenu.onRenameChat}
              archivedAgentsTrigger={chatMenu.archivedAgentsTrigger}
            />
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {chatMenu.renameModal}
    </>
  );
}

interface HeaderMenuProfileItemProps {
  profile: TerminalProfile;
  disabled: boolean;
  onCreateTerminalWithProfile: (profile: TerminalProfile) => void;
}

function HeaderMenuProfileItem({
  profile,
  disabled,
  onCreateTerminalWithProfile,
}: HeaderMenuProfileItemProps) {
  const handleSelect = useCallback(() => {
    onCreateTerminalWithProfile(profile);
  }, [onCreateTerminalWithProfile, profile]);

  const leading = useMemo(
    () => (
      <View style={styles.headerMenuProfileIconWrapper}>
        <TerminalProfileIcon iconKey={getTerminalProfileIcon(profile)} size={16} />
      </View>
    ),
    [profile],
  );

  return (
    <DropdownMenuItem leading={leading} disabled={disabled} onSelect={handleSelect}>
      {profile.name}
    </DropdownMenuItem>
  );
}

export interface WorkspaceHeaderMenuMobileProps extends WorkspaceHeaderMenuDesktopProps {
  pane?: WorkspaceCompactHeaderActions["pane"];
  onExitFocusMode?: () => void;
  workspace: WorkspaceRef;
  scripts: UseWorkspaceScriptsMenuPagesInput;
  showCreateBrowserTab: boolean;
  createTerminalDisabled: boolean;
  canReopenClosedTab: boolean;
  onReopenClosedTab: () => void;
  onCreateTerminal: (input: { profile: TerminalProfile; paneId?: string }) => void;
  onCreateBrowser: (input?: { paneId?: string }) => void;
}

/**
 * Compact layouts have no tab strip. New agent and New terminal sit in the tab switcher's footer;
 * the rarer launches, the pane controls, scripts and plugin buttons sit on one "Tabs and tools"
 * page under the chat menu (owner decision Q475), so the chat menu reads the same as everywhere
 * else.
 *
 * The header has no room for a scripts button, so the ⋯ and the Tabs and tools row carry a dot
 * while a running service is unhealthy.
 */
export function WorkspaceHeaderMenuMobile({
  workspace,
  scripts,
  showCreateBrowserTab,
  createTerminalDisabled,
  canReopenClosedTab,
  onReopenClosedTab,
  onCreateTerminal,
  onCreateBrowser,
  pane,
  onExitFocusMode,
  activeChat,
  ...workspaceActions
}: WorkspaceHeaderMenuMobileProps) {
  const { serverId, workspaceId } = workspace;
  // The button stays mounted across workspaces; an open menu belongs to the one it acts on.
  const [isOpen, setIsOpen] = useKeyedState(workspace.key, false);
  const paneId = pane?.id;
  const handleCreateBrowser = useCallback(
    () => onCreateBrowser({ paneId }),
    [onCreateBrowser, paneId],
  );
  const handleCreateTerminalWithProfile = useCallback(
    (profile: TerminalProfile) => onCreateTerminal({ profile, paneId }),
    [onCreateTerminal, paneId],
  );
  const { t } = useTranslation();
  const router = useRouter();
  const triggerStyle = useIconButtonChromeStyle({ size: "large" });
  const { config } = useDaemonConfig(serverId);
  const profiles = useMemo(
    () => resolveTerminalProfiles(config?.terminalProfiles),
    [config?.terminalProfiles],
  );

  const handleEditProfiles = useCallback(() => {
    router.push(buildSettingsHostSectionRoute(serverId, "terminals") as Href);
  }, [serverId, router]);
  const chatMenu = useWorkspaceHeaderChatMenu({ workspace, activeChat });
  const scriptsMenu = useWorkspaceScriptsMenuPages(scripts);
  const pluginMenu = usePluginWorkspaceMenu(serverId, workspaceId);
  const reopenShortcutKeys = useShortcutKeys("paseo/workspace.tab.reopen-closed");
  const reopenShortcut = useMemo(
    () => (reopenShortcutKeys ? <Shortcut chord={reopenShortcutKeys} /> : undefined),
    [reopenShortcutKeys],
  );
  const toolsTitle = t("chatMenu.tabsAndTools");
  const toolsPage = useMemo<MenuPageDefinition>(
    () => ({
      id: TOOLS_PAGE_ID,
      title: toolsTitle,
      content: (
        <>
          {scriptsMenu.trigger}
          {pluginMenu.rows}
          {showCreateBrowserTab ? (
            <DropdownMenuItem
              testID="workspace-header-new-browser"
              leading={MENU_NEW_BROWSER_ICON}
              onSelect={handleCreateBrowser}
            >
              {t("workspace.header.actions.newBrowser")}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            testID="workspace-header-reopen-closed-tab"
            leading={MENU_REOPEN_CLOSED_ICON}
            trailing={reopenShortcut}
            disabled={!canReopenClosedTab}
            onSelect={onReopenClosedTab}
          >
            {t("workspace.tabs.actions.reopenClosedTab")}
          </DropdownMenuItem>
          {onExitFocusMode ? (
            <DropdownMenuItem onSelect={onExitFocusMode}>
              {t("workspace.tabs.actions.exitFocusMode")}
            </DropdownMenuItem>
          ) : null}
          {pane?.splitRight ? (
            <DropdownMenuItem onSelect={pane.splitRight}>
              {t("workspace.tabs.actions.splitRight")}
            </DropdownMenuItem>
          ) : null}
          {pane?.splitDown ? (
            <DropdownMenuItem onSelect={pane.splitDown}>
              {t("workspace.tabs.actions.splitDown")}
            </DropdownMenuItem>
          ) : null}
          {pane?.toggleMaximized ? (
            <DropdownMenuItem onSelect={pane.toggleMaximized}>
              {t(
                pane.maximized
                  ? "workspace.tabs.actions.restorePane"
                  : "workspace.tabs.actions.maximizePane",
              )}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t("workspace.tabs.actions.terminalProfilesMenu")}</DropdownMenuLabel>
          {profiles.map((profile) => (
            <HeaderMenuProfileItem
              key={profile.id}
              profile={profile}
              disabled={createTerminalDisabled}
              onCreateTerminalWithProfile={handleCreateTerminalWithProfile}
            />
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            testID="workspace-header-edit-terminal-profiles"
            onSelect={handleEditProfiles}
          >
            {t("workspace.tabs.actions.editTerminalProfiles")}
          </DropdownMenuItem>
        </>
      ),
    }),
    [
      canReopenClosedTab,
      createTerminalDisabled,
      handleCreateBrowser,
      handleCreateTerminalWithProfile,
      handleEditProfiles,
      onExitFocusMode,
      onReopenClosedTab,
      pane,
      pluginMenu.rows,
      profiles,
      reopenShortcut,
      scriptsMenu.trigger,
      showCreateBrowserTab,
      t,
      toolsTitle,
    ],
  );
  const pages = useMemo(
    () => [toolsPage, ...scriptsMenu.pages, ...pluginMenu.pages, ...chatMenu.pages],
    [toolsPage, scriptsMenu.pages, pluginMenu.pages, chatMenu.pages],
  );
  const toolsTrigger = useMemo(
    () => (
      <DropdownMenuSubTrigger
        id={TOOLS_PAGE_ID}
        leading={MENU_TOOLS_ICON}
        indicator={scriptsMenu.needsAttention}
        testID="workspace-header-tabs-and-tools"
      >
        {toolsTitle}
      </DropdownMenuSubTrigger>
    ),
    [scriptsMenu.needsAttention, toolsTitle],
  );

  return (
    <>
      <DropdownMenu open={isOpen} onOpenChange={setIsOpen} compactMode="sheet">
        <DropdownMenuTrigger
          testID="workspace-header-menu-trigger"
          style={triggerStyle}
          hitSlop={COMPACT_HEADER_BUTTON_HIT_SLOP}
          accessibilityRole="button"
          accessibilityLabel={
            scriptsMenu.needsAttention
              ? t("workspace.header.actions.workspaceActionsUnhealthy")
              : t("workspace.header.actions.workspaceActions")
          }
        >
          {scriptsMenu.needsAttention ? (
            <WorkspaceHeaderMenuAttentionTriggerIcon />
          ) : (
            <WorkspaceHeaderMenuTriggerIcon />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          width={260}
          testID="workspace-header-menu"
          pages={pages}
          sheetTitle={t("workspace.header.actions.workspaceActions")}
        >
          {chatMenu.workspaceId ? (
            <WorkspaceHeaderChatMenuItems
              {...workspaceActions}
              serverId={workspace.serverId}
              workspaceId={chatMenu.workspaceId}
              workspaceDirectory={chatMenu.workspaceDirectory}
              chat={chatMenu.chat}
              onRenameChat={chatMenu.onRenameChat}
              archivedAgentsTrigger={chatMenu.archivedAgentsTrigger}
              footer={toolsTrigger}
            />
          ) : (
            toolsTrigger
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {chatMenu.renameModal}
    </>
  );
}

const ATTENTION_DOT_SIZE = 6;

const styles = StyleSheet.create((theme) => ({
  headerMenuProfileIconWrapper: {
    width: 16,
    height: 16,
  },
  // The Failed row of Dot colours, like every other status dot: something here stopped with an
  // error (an unhealthy script).
  attentionDot: {
    position: "absolute",
    top: -1,
    right: -2,
    width: ATTENTION_DOT_SIZE,
    height: ATTENTION_DOT_SIZE,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.statusDotDanger,
  },
}));
