import type { WorkspaceCompactHeaderActions } from "./adaptive-workspace-chrome";
import React, {
  Fragment,
  useCallback,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { useTranslation } from "react-i18next";
import Globe from "lucide-react-native/icons/globe";
import LayoutGrid from "lucide-react-native/icons/layout-grid";
import Archive from "lucide-react-native/icons/archive";
import Copy from "lucide-react-native/icons/copy";
import RotateCcw from "lucide-react-native/icons/rotate-ccw";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import SquarePen from "lucide-react-native/icons/square-pen";
import SquareTerminal from "lucide-react-native/icons/square-terminal";
import X from "lucide-react-native/icons/x";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { TerminalProfile } from "@getpaseo/protocol/messages";
import { useActionRegistry } from "@/actions";
import { ChatMenuItems, type ChatMenuChat } from "@/chat-menu/chat-menu-items";
import { useChatMenuPages } from "@/chat-menu/pages";
import { useSheetPresence } from "@/components/ui/isolated-bottom-sheet-modal";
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
import { Icon } from "@/components/ui/icon";
import {
  useIconButtonChromeHitSlop,
  useIconButtonChromeScope,
  useIconButtonChromeStyle,
} from "@/components/ui/icon-button-chrome";
import { useWorkspaceGitMenuPage } from "@/git/workspace-actions";
import { useVerticalBarOverflow } from "@/window-layout";
import type { WorkspaceFileLocation } from "@/workspace/file-open";
import { useWorkspaceOpenInEditorMenuPage } from "@/workspace/open-in-editor/button";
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
import { useTabCloseArchivesChat } from "@/workspace-tabs/close";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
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
  hasUnhealthyScripts,
  useWorkspaceScriptsMenuPages,
  type UseWorkspaceScriptsMenuPagesInput,
} from "@/screens/workspace/scripts";
import { usePluginWorkspaceMenu } from "@/plugins";
import type { SpendMenuChat } from "@/spend/chat-spend-menu-items";
import { useWorkspaceStatus } from "@/workspace-status";

const ThemedGlobe = withUnistyles(Globe);
const ThemedLayoutGrid = withUnistyles(LayoutGrid);
const ThemedRotateCcw = withUnistyles(RotateCcw);
const ThemedRotateCw = withUnistyles(RotateCw);
const ThemedArchive = withUnistyles(Archive);
const ThemedCopy = withUnistyles(Copy);
const ThemedX = withUnistyles(X);
const ThemedSquarePen = withUnistyles(SquarePen);
const ThemedSquareTerminal = withUnistyles(SquareTerminal);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const MENU_NEW_BROWSER_ICON = <ThemedGlobe size={16} uniProps={mutedColorMapping} />;
const MENU_REOPEN_CLOSED_ICON = <ThemedRotateCcw size={16} uniProps={mutedColorMapping} />;
const MENU_TOOLS_ICON = <ThemedLayoutGrid size={16} uniProps={mutedColorMapping} />;
const MENU_NEW_AGENT_ICON = <ThemedSquarePen size={16} uniProps={mutedColorMapping} />;
const MENU_NEW_TERMINAL_ICON = <ThemedSquareTerminal size={16} uniProps={mutedColorMapping} />;
const MENU_COPY_ICON = <ThemedCopy size={16} uniProps={mutedColorMapping} />;
const MENU_ARCHIVE_CHAT_ICON = <ThemedArchive size={16} uniProps={mutedColorMapping} />;
const MENU_CLOSE_ICON = <ThemedX size={16} uniProps={mutedColorMapping} />;
const MENU_RELOAD_ICON = <ThemedRotateCw size={16} uniProps={mutedColorMapping} />;
const TOOLS_PAGE_ID = "workspaceHeaderTools";
const NO_LABELS: readonly string[] = [];

function WorkspaceHeaderMenuTriggerIcon() {
  return <Icon name="more" bareTone="extraMuted" />;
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
  /**
   * Opens the workspace's rename dialog. The menu holds none of its own: the phone and the wide
   * layout each have a header, and a window that changes from one to the other keeps the name he
   * typed.
   */
  onRenameTab: (tab: { target: WorkspaceTabTarget }) => void;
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
}

/** What the header's chat menu needs outside its content: its pages and the chat it acts on. */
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
  return {
    chat,
    workspaceId,
    workspaceDirectory: fields?.workspaceDirectory ?? null,
    pages,
    archivedAgentsTrigger,
  };
}

interface WorkspaceHeaderChatMenuItemsProps extends WorkspaceHeaderWorkspaceActions {
  serverId: string;
  workspaceId: string;
  workspaceDirectory: string | null;
  chat: ChatMenuChat | null;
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
  onRenameTab,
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
  const handleRenameChat = useCallback(() => {
    if (chat) onRenameTab({ target: { kind: "agent", agentId: chat.agentId } });
  }, [chat, onRenameTab]);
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
      onRenameChat={handleRenameChat}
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

export interface WorkspaceHeaderCollapsedAccessories {
  cwd: string | null;
  projectId: string | null;
  activeFile?: WorkspaceFileLocation | null;
  scripts: UseWorkspaceScriptsMenuPagesInput;
}

/**
 * Wide layouts make tabs from the tab strip's `+` menu, so this one is the chat menu only: the
 * same rows as the sidebar row's menu (owner decisions Q468-Q474), plus any labelled workspace
 * accessories folded in on narrow wide-touch top rows.
 */
export interface WorkspaceHeaderMenuDesktopProps extends WorkspaceHeaderWorkspaceActions {
  workspace: WorkspaceRef;
  /** The chat in the active tab: This chat acts on it. */
  activeChat: SpendMenuChat | null;
  collapsedAccessories?: WorkspaceHeaderCollapsedAccessories | null;
}

function VerticalBarOverflowMenuSection() {
  const overflowTriggers = useVerticalBarOverflow();
  if (overflowTriggers.length === 0) return null;
  return (
    <>
      {overflowTriggers.map((trigger) => (
        <Fragment key={trigger.id}>{trigger.overflowMenuItem}</Fragment>
      ))}
      <DropdownMenuSeparator />
    </>
  );
}

function WorkspaceHeaderMenuDesktopFrame({
  workspace,
  activeChat,
  extraPages,
  extraItems,
  needsAttention = false,
  ...workspaceActions
}: WorkspaceHeaderWorkspaceActions & {
  workspace: WorkspaceRef;
  activeChat: SpendMenuChat | null;
  extraPages?: readonly MenuPageDefinition[];
  extraItems?: ReactElement | null;
  needsAttention?: boolean;
}) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useKeyedState(workspace.key, false);
  const chromeScope = useIconButtonChromeScope();
  const triggerStyle = useIconButtonChromeStyle({ size: "large" });
  const chromeHitSlop = useIconButtonChromeHitSlop("large");
  const chatMenu = useWorkspaceHeaderChatMenu({ workspace, activeChat });
  const pages = useMemo(
    () => (extraPages ? [...extraPages, ...chatMenu.pages] : chatMenu.pages),
    [chatMenu.pages, extraPages],
  );
  return (
    <DropdownMenu open={isOpen} onOpenChange={setIsOpen}>
      <DropdownMenuTrigger
        testID="workspace-header-menu-trigger"
        style={triggerStyle}
        hitSlop={chromeHitSlop}
        accessibilityRole="button"
        accessibilityLabel={
          needsAttention
            ? t("workspace.header.actions.workspaceActionsUnhealthy")
            : t("workspace.header.actions.workspaceActions")
        }
      >
        {needsAttention ? (
          <WorkspaceHeaderMenuAttentionTriggerIcon />
        ) : (
          <WorkspaceHeaderMenuTriggerIcon />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={chromeScope === "pill" ? "end" : "start"}
        width={260}
        testID="workspace-header-menu"
        pages={pages}
      >
        <VerticalBarOverflowMenuSection />
        {extraItems}
        {chatMenu.workspaceId ? (
          <WorkspaceHeaderChatMenuItems
            {...workspaceActions}
            serverId={workspace.serverId}
            workspaceId={chatMenu.workspaceId}
            workspaceDirectory={chatMenu.workspaceDirectory}
            chat={chatMenu.chat}
            archivedAgentsTrigger={chatMenu.archivedAgentsTrigger}
          />
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WorkspaceHeaderMenuCollapsedDesktop({
  workspace,
  collapsedAccessories,
  ...workspaceActions
}: Omit<WorkspaceHeaderMenuDesktopProps, "collapsedAccessories"> & {
  collapsedAccessories: WorkspaceHeaderCollapsedAccessories;
}) {
  const gitMenu = useWorkspaceGitMenuPage({
    serverId: workspace.serverId,
    workspaceId: workspace.workspaceId,
    cwd: collapsedAccessories.cwd,
  });
  const openInEditorMenu = useWorkspaceOpenInEditorMenuPage({
    serverId: workspace.serverId,
    cwd: collapsedAccessories.cwd,
    projectId: collapsedAccessories.projectId,
    activeFile: collapsedAccessories.activeFile,
  });
  const scriptsMenu = useWorkspaceScriptsMenuPages(collapsedAccessories.scripts);
  const pluginMenu = usePluginWorkspaceMenu(workspace.serverId, workspace.workspaceId);
  const extraPages = useMemo(
    () => [...gitMenu.pages, ...scriptsMenu.pages, ...pluginMenu.pages, ...openInEditorMenu.pages],
    [gitMenu.pages, openInEditorMenu.pages, pluginMenu.pages, scriptsMenu.pages],
  );
  const hasAny = Boolean(
    gitMenu.trigger ||
    openInEditorMenu.trigger ||
    scriptsMenu.trigger ||
    pluginMenu.rows.length > 0,
  );
  const extraItems = hasAny ? (
    <>
      {gitMenu.trigger}
      {scriptsMenu.trigger}
      {pluginMenu.rows}
      {openInEditorMenu.trigger}
      <DropdownMenuSeparator />
    </>
  ) : null;
  return (
    <WorkspaceHeaderMenuDesktopFrame
      workspace={workspace}
      extraPages={extraPages}
      extraItems={extraItems}
      needsAttention={scriptsMenu.needsAttention}
      {...workspaceActions}
    />
  );
}

export function WorkspaceHeaderMenuDesktop({
  workspace,
  collapsedAccessories,
  ...workspaceActions
}: WorkspaceHeaderMenuDesktopProps) {
  if (collapsedAccessories) {
    return (
      <WorkspaceHeaderMenuCollapsedDesktop
        workspace={workspace}
        collapsedAccessories={collapsedAccessories}
        {...workspaceActions}
      />
    );
  }
  return <WorkspaceHeaderMenuDesktopFrame workspace={workspace} {...workspaceActions} />;
}

interface HeaderMenuProfileItemProps {
  profile: TerminalProfile;
  onCreateTerminalWithProfile: (profile: TerminalProfile) => void;
}

function HeaderMenuProfileItem({
  profile,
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
    <DropdownMenuItem leading={leading} onSelect={handleSelect}>
      {profile.name}
    </DropdownMenuItem>
  );
}

/** The only tab of a workspace, when it is a chat. */
export interface SoleChat {
  tabId: string;
  target: Extract<WorkspaceTabTarget, { kind: "agent" }>;
}

/** The rows the tab switcher has for a chat and the chat menu does not. */
function SoleChatRows({
  serverId,
  chat: { tabId, target },
  onReloadAgent,
  onCopyResumeCommand,
  onCloseTab,
}: {
  serverId: string;
  chat: SoleChat;
} & Pick<WorkspaceHeaderMenuMobileProps, "onReloadAgent" | "onCopyResumeCommand" | "onCloseTab">) {
  const { t } = useTranslation();
  const { agentId } = target;
  const closeArchivesChat = useTabCloseArchivesChat(serverId, target);
  const handleReload = useCallback(() => void onReloadAgent(agentId), [agentId, onReloadAgent]);
  const handleCopy = useCallback(
    () => void onCopyResumeCommand(agentId),
    [agentId, onCopyResumeCommand],
  );
  const handleClose = useCallback(() => void onCloseTab(tabId), [onCloseTab, tabId]);
  return (
    <>
      <DropdownMenuItem
        testID="workspace-header-copy-resume-command"
        leading={MENU_COPY_ICON}
        onSelect={handleCopy}
      >
        {t("workspace.tabs.menu.copyResumeCommand")}
      </DropdownMenuItem>
      <DropdownMenuItem
        testID="workspace-header-reload-agent"
        leading={MENU_RELOAD_ICON}
        onSelect={handleReload}
      >
        {t("workspace.tabs.menu.reloadAgent")}
      </DropdownMenuItem>
      <DropdownMenuItem
        testID="workspace-header-close-chat"
        leading={closeArchivesChat ? MENU_ARCHIVE_CHAT_ICON : MENU_CLOSE_ICON}
        onSelect={handleClose}
      >
        {t(closeArchivesChat ? "consequences.archiveChat" : "workspace.tabs.menu.close")}
      </DropdownMenuItem>
    </>
  );
}

export interface WorkspaceHeaderMenuMobileProps extends WorkspaceHeaderMenuDesktopProps {
  pane?: WorkspaceCompactHeaderActions["pane"];
  onExitFocusMode?: () => void;
  workspace: WorkspaceRef;
  scripts: UseWorkspaceScriptsMenuPagesInput;
  showCreateBrowserTab: boolean;
  canReopenClosedTab: boolean;
  onReopenClosedTab: () => void;
  onCreateTerminal: (input: { profile?: TerminalProfile; paneId?: string }) => void;
  onCreateDraft: (input: { paneId?: string }) => void;
  /**
   * The workspace's only tab, when the header shows no tab switcher for it: the menu then offers
   * what the switcher did.
   */
  soleChat: SoleChat | null;
  onReloadAgent: (agentId: string) => Promise<void> | void;
  onCopyResumeCommand: (agentId: string) => Promise<void> | void;
  onCloseTab: (tabId: string) => Promise<void> | void;
  onCreateBrowser: (input?: { paneId?: string }) => void;
}

/**
 * Keyed open state paired with `useSheetPresence`. While closed (`openKey === null`), rebinding
 * `key` performs zero render-phase `setState` calls; opening mounts the sheet on the same render;
 * closing keeps it mounted until `release` runs (including batched sheet-initiated swipe
 * dismissals) or until `key` / panel activity changes.
 */
export function useKeyedSheetOpenState(key: string) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const rawOpen = openKey === key;
  const { mounted, release } = useSheetPresence(rawOpen, key);
  const open = mounted && rawOpen;
  if (openKey !== null && !open) {
    setOpenKey(null);
  }
  const setOpen = useCallback(
    (next: boolean) => {
      setOpenKey((current) => {
        if (next) return key;
        return current === key ? null : current;
      });
    },
    [key],
  );
  return { open, setOpen, mounted, release };
}

export interface WorkspaceHeaderMenuMobileShellProps {
  workspaceKey: string;
  needsAttention: boolean;
  renderContent: (onDismissed: () => void) => ReactElement;
}

/**
 * Closed trigger + keyed sheet-presence host for the compact workspace header menu. Keeps all menu
 * queries, action bindings, and item trees unmounted until the user opens the menu, and tears them
 * down again once the surface dismisses.
 */
export function WorkspaceHeaderMenuMobileShell({
  workspaceKey,
  needsAttention,
  renderContent,
}: WorkspaceHeaderMenuMobileShellProps) {
  const {
    open: isOpen,
    setOpen: setIsOpen,
    mounted,
    release,
  } = useKeyedSheetOpenState(workspaceKey);
  const { t } = useTranslation();
  const triggerStyle = useIconButtonChromeStyle({ size: "large" });
  const chromeHitSlop = useIconButtonChromeHitSlop("large");

  return (
    <DropdownMenu open={isOpen} onOpenChange={setIsOpen} compactMode="sheet">
      <DropdownMenuTrigger
        testID="workspace-header-menu-trigger"
        style={triggerStyle}
        hitSlop={chromeHitSlop ?? COMPACT_HEADER_BUTTON_HIT_SLOP}
        accessibilityRole="button"
        accessibilityLabel={
          needsAttention
            ? t("workspace.header.actions.workspaceActionsUnhealthy")
            : t("workspace.header.actions.workspaceActions")
        }
      >
        {needsAttention ? (
          <WorkspaceHeaderMenuAttentionTriggerIcon />
        ) : (
          <WorkspaceHeaderMenuTriggerIcon />
        )}
      </DropdownMenuTrigger>
      {mounted ? renderContent(release) : null}
    </DropdownMenu>
  );
}

export function WorkspaceHeaderMenuMobileContent({
  workspace,
  scripts,
  showCreateBrowserTab,
  canReopenClosedTab,
  onReopenClosedTab,
  onCreateTerminal,
  onCreateDraft,
  soleChat,
  onReloadAgent,
  onCopyResumeCommand,
  onCloseTab,
  onCreateBrowser,
  pane,
  onExitFocusMode,
  activeChat,
  onDismissed,
  ...workspaceActions
}: WorkspaceHeaderMenuMobileProps & { onDismissed?: () => void }) {
  const { serverId, workspaceId } = workspace;
  const paneId = pane?.id;
  const handleCreateBrowser = useCallback(
    () => onCreateBrowser({ paneId }),
    [onCreateBrowser, paneId],
  );
  const handleCreateTerminalWithProfile = useCallback(
    (profile: TerminalProfile) => onCreateTerminal({ profile, paneId }),
    [onCreateTerminal, paneId],
  );
  const handleNewAgent = useCallback(() => onCreateDraft({ paneId }), [onCreateDraft, paneId]);
  const handleNewTerminal = useCallback(
    () => onCreateTerminal({ paneId }),
    [onCreateTerminal, paneId],
  );
  const { t } = useTranslation();
  const router = useRouter();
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
          {soleChat ? (
            <SoleChatRows
              serverId={serverId}
              chat={soleChat}
              onReloadAgent={onReloadAgent}
              onCopyResumeCommand={onCopyResumeCommand}
              onCloseTab={onCloseTab}
            />
          ) : null}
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
      handleCreateBrowser,
      handleCreateTerminalWithProfile,
      handleEditProfiles,
      onExitFocusMode,
      onCloseTab,
      onCopyResumeCommand,
      onReloadAgent,
      onReopenClosedTab,
      pane,
      soleChat,
      pluginMenu.rows,
      profiles,
      reopenShortcut,
      scriptsMenu.trigger,
      showCreateBrowserTab,
      t,
      toolsTitle,
      serverId,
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
    <DropdownMenuContent
      align="start"
      width={260}
      testID="workspace-header-menu"
      pages={pages}
      sheetTitle={t("workspace.header.actions.workspaceActions")}
      onDismissed={onDismissed}
    >
      <VerticalBarOverflowMenuSection />
      {/* First, because the chat's own rows fill a phone's screen. */}
      {soleChat ? (
        <>
          <DropdownMenuItem
            testID="workspace-header-new-agent"
            leading={MENU_NEW_AGENT_ICON}
            onSelect={handleNewAgent}
          >
            {t("workspace.header.actions.newAgent")}
          </DropdownMenuItem>
          <DropdownMenuItem
            testID="workspace-header-new-terminal"
            leading={MENU_NEW_TERMINAL_ICON}
            onSelect={handleNewTerminal}
          >
            {t("workspace.header.actions.newTerminal")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      ) : null}
      {chatMenu.workspaceId ? (
        <WorkspaceHeaderChatMenuItems
          {...workspaceActions}
          serverId={workspace.serverId}
          workspaceId={chatMenu.workspaceId}
          workspaceDirectory={chatMenu.workspaceDirectory}
          chat={chatMenu.chat}
          archivedAgentsTrigger={chatMenu.archivedAgentsTrigger}
          footer={toolsTrigger}
        />
      ) : (
        toolsTrigger
      )}
    </DropdownMenuContent>
  );
}

/**
 * Compact layouts have no tab strip. New agent and New terminal sit in the tab switcher's footer,
 * and with one chat open, when a phone shows no switcher, at the top of this menu;
 * the rarer launches, the pane controls, scripts and plugin buttons sit on one "Tabs and tools"
 * page under the chat menu (owner decision Q475), so the chat menu reads the same as everywhere
 * else.
 *
 * The header has no room for a scripts button, so the ⋯ and the Tabs and tools row carry a dot
 * while a running service is unhealthy.
 */
export function WorkspaceHeaderMenuMobile(props: WorkspaceHeaderMenuMobileProps) {
  const needsAttention = hasUnhealthyScripts(props.scripts.scripts);
  const renderContent = useCallback(
    (onDismissed: () => void) => (
      <WorkspaceHeaderMenuMobileContent {...props} onDismissed={onDismissed} />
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
