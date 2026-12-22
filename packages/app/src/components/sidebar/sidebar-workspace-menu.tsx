import {
  useCallback,
  useMemo,
  type ComponentProps,
  type PropsWithChildren,
  type ReactElement,
} from "react";
import { useTranslation } from "react-i18next";
import type { GestureResponderEvent, PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Archive from "lucide-react-native/icons/archive";
import MoreVertical from "lucide-react-native/icons/ellipsis-vertical";
import { ChatMenuItems } from "@/chat-menu/chat-menu-items";
import { useChatMenuPages } from "@/chat-menu/pages";
import { PressHighlight } from "@/components/ui/press-highlight";
import { isWeb } from "@/constants/platform";
import { usePointerCapabilities } from "@/hooks/pointer-capabilities";
import { getForgePresentation, normalizeForge } from "@/git/forge";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { useAppSettings } from "@/hooks/use-settings";
import { useWorkspaceHasUnsentDraft } from "@/hooks/use-workspace-has-unsent-draft";
import { useWorkspaceNoteBadge } from "@/notes/chat-badges-store";
import { chatNoteBadgeLabels } from "@/components/sidebar/sidebar-note-badge";
import { useCopyThreadAgentId, useThreadRootAgentId } from "@/hooks/use-copy-agent-id";
import { useHostFeature } from "@/runtime/host-features";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { shouldShowWorkspaceSetup } from "@/stores/workspace-setup-store";
import { densityIconProps } from "@/styles/density";
import type { Theme } from "@/styles/theme";
import type { ShortcutKey } from "@/utils/format-shortcut";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { resolveSidebarWorkspaceAccessibilityLabel } from "@/components/sidebar/sidebar-workspace-title";
import { bySizing } from "@/components/ui/control-geometry";
import { TRAILING_GLYPH_INSET, trailingRailMargin } from "@/components/sidebar/sidebar-metrics";
import {
  workspaceServiceLabelKey,
  type WorkspaceServiceSummary,
} from "@/components/sidebar/workspace-meta-row";
import type { WorkspaceLabelTarget } from "@/workspace-labels/picker";

const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});

const ThemedMoreVertical = withUnistyles(MoreVertical);
/** Larger on touch so the kebab is an easy tap target. */
const KEBAB_BOX = { touch: 32, pointer: 18 };
/** What the touch kebab takes from the title: its box, less what hangs past the content's end. */
export const KEBAB_TOUCH_SLOT_WIDTH = KEBAB_BOX.touch / 2 + TRAILING_GLYPH_INSET;
/** Trimmed top slop prevents overlap with the touch project '+' button immediately above. */
const KEBAB_HIT_SLOP = { top: 4, bottom: 8, left: 8, right: 8 } as const;
const ThemedArchive = withUnistyles(Archive);

/** Pointer-only, so it is always the kebab's pointer size. */
const ARCHIVE_BUTTON_SIZE = 18;
/** Keeps a press aimed at the kebab from landing on the one-click archive. */
const ARCHIVE_BUTTON_KEBAB_GAP = 8;
/** The width the archive button and its gap take up left of the kebab. */
export const ARCHIVE_BUTTON_FOOTPRINT = ARCHIVE_BUTTON_SIZE + ARCHIVE_BUTTON_KEBAB_GAP;

const triggerIconProps = densityIconProps("sm", foregroundMutedColorMapping);
const triggerIconHoveredProps = densityIconProps("sm", foregroundColorMapping);

export function renderTriggerIcon({ hovered }: { hovered?: boolean }) {
  return <ThemedMoreVertical uniProps={hovered ? triggerIconHoveredProps : triggerIconProps} />;
}

function renderArchiveIcon({ hovered }: PressableStateCallbackType & { hovered?: boolean }) {
  return <ThemedArchive uniProps={hovered ? triggerIconHoveredProps : triggerIconProps} />;
}

/** One-click archive beside the kebab, for pointer rows that reveal it on hover. */
export function SidebarWorkspaceArchiveButton({
  workspaceKey,
  onArchive,
}: {
  workspaceKey: string;
  onArchive: () => void;
}) {
  const { t } = useTranslation();
  return (
    <PressHighlight
      hitSlop={4}
      style={archiveButtonStyle}
      onPress={onArchive}
      accessibilityRole={isWeb ? undefined : "button"}
      accessibilityLabel={t("sidebar.workspace.actions.archiveWorkspace")}
      testID={`sidebar-workspace-archive-button-${workspaceKey}`}
    >
      {renderArchiveIcon}
    </PressHighlight>
  );
}

/**
 * What a sidebar thread row hands its menus. The rows that act on the row itself, or open a
 * dialog that must outlive the menu, come from the row; the menu reads the rest when it opens.
 */
export interface SidebarWorkspaceMenuActions {
  onCopyPath?: () => void;
  onCopyBranchName?: () => void;
  /** Rename workspace. */
  onRename?: () => void;
  /** Rename the thread's chat. */
  onRenameChat?: () => void;
  onImportSession?: () => void;
  onMarkAsRead?: () => void;
  onMarkAsUnread?: () => void;
  onSelectWorkspace?: () => void;
  onArchive?: () => void;
  archiveLabel?: string;
  archiveStatus?: "idle" | "pending" | "success";
  archivePendingLabel?: string;
  archiveShortcutKeys?: ShortcutKey[][] | null;
  isPinned?: boolean;
  onTogglePin?: () => void;
}

export interface SidebarWorkspaceMenuProps {
  workspace: SidebarWorkspaceEntry;
  actions: SidebarWorkspaceMenuActions;
  openInFileManagerPath?: string | null;
  /**
   * Lifted so the row that reveals the kebab can keep it mounted while its menu is up. See
   * `useOpenKebabMenuVisibility`.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** Show setup's handler while the workspace's setup is worth showing, for the sidebar menus. */
export function useWorkspaceShowSetup(
  serverId: string,
  workspaceId: string,
): (() => void) | undefined {
  const setupStatus = useSessionStore(
    (state) => state.sessions[serverId]?.workspaces.get(workspaceId)?.setupStatus ?? null,
  );
  const supportsSetupObservation = useHostFeature(serverId, "workspaceSetupObservation");
  const handleShowSetup = useCallback(() => {
    navigateToWorkspace({ serverId, workspaceId, target: { kind: "setup", workspaceId } });
  }, [serverId, workspaceId]);
  return shouldShowWorkspaceSetup(setupStatus, supportsSetupObservation)
    ? handleShowSetup
    : undefined;
}

/** The one chat menu (`ChatMenuItems`) for a sidebar thread row: kebab and right click alike. */
function SidebarWorkspaceMenuItems({
  workspace,
  actions,
  openInFileManagerPath,
  archivedAgentsTrigger,
}: {
  workspace: SidebarWorkspaceEntry;
  actions: SidebarWorkspaceMenuActions;
  openInFileManagerPath?: string | null;
  archivedAgentsTrigger: ReactElement | null;
}): ReactElement {
  const { serverId, workspaceId, workspaceKey } = workspace;
  const copyAgentId = useCopyThreadAgentId(serverId, workspaceId);
  const threadAgentId = useThreadRootAgentId(serverId, workspaceId);
  const chat = useMemo(
    () => (threadAgentId ? { serverId, agentId: threadAgentId } : null),
    [serverId, threadAgentId],
  );
  const onShowSetup = useWorkspaceShowSetup(serverId, workspaceId);
  const testID = useCallback(
    (slug: string) => `sidebar-workspace-menu-${slug}-${workspaceKey}`,
    [workspaceKey],
  );
  const { onArchive, onTogglePin, onCopyPath, onImportSession } = actions;
  const pin = useMemo(
    () => (onTogglePin ? { pinned: actions.isPinned ?? false, onToggle: onTogglePin } : null),
    [actions.isPinned, onTogglePin],
  );
  const archive = useMemo(
    () =>
      onArchive
        ? {
            label: actions.archiveLabel ?? "",
            onSelect: onArchive,
            status: actions.archiveStatus,
            pendingLabel: actions.archivePendingLabel,
            shortcutKeys: actions.archiveShortcutKeys,
          }
        : null,
    [
      actions.archiveLabel,
      actions.archivePendingLabel,
      actions.archiveShortcutKeys,
      actions.archiveStatus,
      onArchive,
    ],
  );

  const copyPath = useMemo(() => (onCopyPath ? { onSelect: onCopyPath } : null), [onCopyPath]);
  const importSession = useMemo(
    () => (onImportSession ? { onSelect: onImportSession } : null),
    [onImportSession],
  );
  const openInFileManager = useMemo(
    () => ({ serverId, path: openInFileManagerPath }),
    [openInFileManagerPath, serverId],
  );

  return (
    <ChatMenuItems
      chat={chat}
      // The confirm names the chat as its row does.
      chatName={workspace.name}
      testID={testID}
      onCopyAgentId={copyAgentId}
      onRenameChat={actions.onRenameChat}
      onMarkAsRead={actions.onMarkAsRead}
      onMarkAsUnread={actions.onMarkAsUnread}
      pin={pin}
      labels
      onSelectChats={actions.onSelectWorkspace}
      archive={archive}
      copyPath={copyPath}
      openInFileManager={openInFileManager}
      onCopyBranchName={actions.onCopyBranchName}
      onRenameWorkspace={actions.onRename}
      importSession={importSession}
      archivedAgentsTrigger={archivedAgentsTrigger}
      onShowSetup={onShowSetup}
    />
  );
}

export function SidebarWorkspaceMenu({
  workspace,
  actions,
  openInFileManagerPath,
  open,
  onOpenChange,
}: SidebarWorkspaceMenuProps) {
  const { t } = useTranslation();
  const workspaceTarget = useMemo<WorkspaceLabelTarget>(
    () => ({
      serverId: workspace.serverId,
      workspaceId: workspace.workspaceId,
      labels: workspace.labels ?? [],
    }),
    [workspace.serverId, workspace.workspaceId, workspace.labels],
  );
  const { pages, archivedAgentsTrigger } = useChatMenuPages(
    workspaceTarget,
    `sidebar-workspace-menu-archived-agents-${workspace.workspaceKey}`,
  );
  return (
    <DropdownMenu compactMode="sheet" open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        hitSlop={KEBAB_HIT_SLOP}
        style={triggerStyle}
        accessibilityRole={isWeb ? undefined : "button"}
        accessibilityLabel={t("sidebar.workspace.actions.menu")}
        testID={`sidebar-workspace-kebab-${workspace.workspaceKey}`}
      >
        {renderTriggerIcon}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        width={260}
        pages={pages}
        sheetTitle={t("sidebar.workspace.actions.menu")}
      >
        <SidebarWorkspaceMenuItems
          workspace={workspace}
          actions={actions}
          openInFileManagerPath={openInFileManagerPath}
          archivedAgentsTrigger={archivedAgentsTrigger}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type ContextTriggerProps = Omit<
  ComponentProps<typeof ContextMenuTrigger>,
  "children" | "enabledOnMobile" | "highlightStyle"
>;

export function SidebarWorkspaceContextMenu({
  children,
  contextMenuOpen,
  onContextMenuOpenChange,
  workspace,
  leadingProjectName,
  hostBadgeLabel,
  serviceSummary,
  actions,
  openInFileManagerPath,
  accessibilityLabel,
  highlightStyle,
  ...triggerProps
}: PropsWithChildren<
  ContextTriggerProps & {
    actions: SidebarWorkspaceMenuActions;
    openInFileManagerPath?: string | null;
    contextMenuOpen: boolean;
    onContextMenuOpenChange: (open: boolean) => void;
    workspace: SidebarWorkspaceEntry;
    leadingProjectName?: string | null;
    hostBadgeLabel?: string | null;
    serviceSummary?: WorkspaceServiceSummary | null;
    highlightStyle: ComponentProps<typeof ContextMenuTrigger>["highlightStyle"];
  }
>) {
  const {
    settings: { workspaceTitleSource },
  } = useAppSettings();
  const { t } = useTranslation();
  const hasUnsentDraft = useWorkspaceHasUnsentDraft(workspace);
  const noteBadge = useWorkspaceNoteBadge(workspace.serverId, workspace.workspaceId);
  const pullRequestLabel = workspace.prHint
    ? t("workspace.git.pr.accessibility.pullRequest", {
        number: workspace.prHint.number,
        context: getForgePresentation(normalizeForge(workspace.prHint.forge)).changeRequestContext,
      })
    : null;
  const rowAccessibilityLabel = resolveSidebarWorkspaceAccessibilityLabel({
    workspace,
    workspaceTitleSource,
    leadingProjectName,
    hostBadgeLabel,
    pullRequestLabel,
    serviceLabel: serviceSummary
      ? t(workspaceServiceLabelKey(serviceSummary), { name: serviceSummary.name })
      : null,
    hasUnsentDraft,
    noteLabels: chatNoteBadgeLabels(noteBadge, t),
    t,
  });
  const { finePointer } = usePointerCapabilities();
  const workspaceTarget = useMemo<WorkspaceLabelTarget | null>(
    () =>
      finePointer
        ? {
            serverId: workspace.serverId,
            workspaceId: workspace.workspaceId,
            labels: workspace.labels ?? [],
          }
        : null,
    [finePointer, workspace],
  );
  const { pages, archivedAgentsTrigger } = useChatMenuPages(
    workspaceTarget,
    `sidebar-workspace-menu-archived-agents-${workspace.workspaceKey}`,
  );
  const checkboxSpaceKeyProps = useMemo(() => {
    if (!isWeb || triggerProps.accessibilityRole !== "checkbox" || !triggerProps.onPress) {
      return {};
    }
    const onPress = triggerProps.onPress;
    return {
      // React Native Web's Pressable activates Space only for role="button", not checkbox.
      onKeyDown: (event: {
        key?: string;
        repeat?: boolean;
        target?: unknown;
        currentTarget?: unknown;
        preventDefault?: () => void;
      }) => {
        if (triggerProps.disabled) return;
        if (event.target !== event.currentTarget) return;
        if (event.key === " " || event.key === "Spacebar") {
          event.preventDefault?.();
          if (!event.repeat) {
            onPress(event as unknown as GestureResponderEvent);
          }
        }
      },
    };
  }, [triggerProps.accessibilityRole, triggerProps.disabled, triggerProps.onPress]);

  return (
    <ContextMenu
      open={contextMenuOpen}
      onOpenChange={onContextMenuOpenChange}
      enabledOnMobile={false}
    >
      <ContextMenuTrigger
        {...triggerProps}
        {...checkboxSpaceKeyProps}
        accessibilityLabel={accessibilityLabel ?? rowAccessibilityLabel}
        highlightStyle={highlightStyle}
      >
        {children}
      </ContextMenuTrigger>
      {finePointer ? (
        <ContextMenuContent
          align="start"
          width={260}
          testID={`sidebar-workspace-context-menu-${workspace.workspaceKey}`}
          pages={pages}
        >
          <SidebarWorkspaceMenuItems
            workspace={workspace}
            actions={actions}
            openInFileManagerPath={openInFileManagerPath}
            archivedAgentsTrigger={archivedAgentsTrigger}
          />
        </ContextMenuContent>
      ) : null}
    </ContextMenu>
  );
}

export function triggerStyle({
  hovered = false,
}: PressableStateCallbackType & { hovered?: boolean }) {
  return [styles.trigger, hovered && styles.triggerHovered];
}

function archiveButtonStyle({
  hovered = false,
}: PressableStateCallbackType & { hovered?: boolean }) {
  return [styles.archiveButton, hovered && styles.triggerHovered];
}

const styles = StyleSheet.create((theme) => ({
  trigger: {
    width: bySizing(KEBAB_BOX),
    height: bySizing(KEBAB_BOX),
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 4,
    // Center the touch box on the 20px title line it is anchored to.
    marginTop: bySizing({ touch: -6, pointer: 0 }),
    // The padded hit box grows out from the dots, which sit on the trailing glyph rail.
    marginRight: trailingRailMargin(KEBAB_BOX),
  },
  triggerHovered: {
    backgroundColor: theme.colors.interactionHighlight,
  },
  // The kebab's box without its offsets: the archive glyph fills its view box, so it needs
  // none of the nudging the three dots do.
  archiveButton: {
    width: ARCHIVE_BUTTON_SIZE,
    height: ARCHIVE_BUTTON_SIZE,
    marginRight: ARCHIVE_BUTTON_KEBAB_GAP,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 4,
  },
}));
