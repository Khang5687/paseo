import { sidebarMetrics, SIDEBAR_CONTENT_END_INSET } from "@/components/sidebar/sidebar-metrics";
import { useWorkspaceRowPress } from "../../../../../modules/paseo-press-feedback";
import { memo, useCallback, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { View, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { useArtBehindSidebar } from "@/skins/apply-surfaces";
import {
  getSidebarBackdropStyle,
  useSidebarSurface,
  useSidebarSurfaceBackdrops,
  useSidebarSurfaceStyles,
} from "@/components/sidebar-surface";
import { rowAskerLabel, useRowAsker } from "@/components/sidebar/row-asker";
import { getSidebarRowBackdrop } from "@/components/sidebar/sidebar-row-backdrop";
import { SidebarRowGrip } from "@/components/sidebar/sidebar-row-grip";
import { SidebarThreadChildren } from "@/components/sidebar/sidebar-thread-children";
import { useChatMenuImportSession } from "@/chat-menu/import-session";
import { useChatRename } from "@/chat-menu/rename-chat";
import {
  SidebarWorkspaceContextMenu,
  SidebarWorkspaceMenu,
  type SidebarWorkspaceMenuActions,
} from "@/components/sidebar/sidebar-workspace-menu";
import {
  resolveTrailingActionVisibility,
  SidebarWorkspaceRowContent,
  SidebarWorkspaceRowFrame,
  SidebarWorkspaceTrailingActionBase,
  SidebarWorkspaceTrailingActionOverlay,
  SidebarWorkspaceTrailingActionSlot,
  sidebarWorkspaceRowStyles,
  type SidebarWorkspaceTrailingPresentation,
  type SidebarWorkspaceTrailingSlotReservation,
} from "@/components/sidebar/sidebar-workspace-row-content";
import { useOpenKebabMenuVisibility } from "@/components/ui/use-open-kebab-menu-visibility";
import { selectWorkspaceServiceSummary } from "@/components/sidebar/workspace-meta-row";
import {
  SidebarWorkspaceTrailingContent,
  useSidebarWorkspaceTrailing,
  type SidebarWorkspaceTrailing,
} from "@/components/sidebar/workspace-trailing";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isWeb as platformIsWeb } from "@/constants/platform";
import { showsSidebarServiceStatus } from "@/constants/presentation";
import { useToast } from "@/contexts/toast-context";
import { DragHandle } from "@/dnd";
import { useRevealsWithoutHover } from "@/hooks/hover-reveal";
import { readThreadRootAgentId } from "@/hooks/use-copy-agent-id";
import { useIsProjectLastOpenRow } from "@/hooks/use-is-project-last-open-row";
import type { ToggleSidebarWorkspacePin } from "@/hooks/use-sidebar-workspace-pin";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { useWorkspaceClipboardActions } from "@/hooks/use-workspace-clipboard-actions";
import { useWorkspaceReadState } from "@/hooks/use-workspace-read-state";
import type { HostBadgeModel } from "@/hosts/appearance";
import { useShortcutKeys } from "@/keyboard";
import {
  useIsSidebarSelectionMode,
  useIsWorkspaceBulkSelected,
  useSidebarSelectionStore,
  useWorkspaceSelectionPress,
} from "@/sidebar-selection";

import type { SidebarSurfaceBackdrop } from "@/styles/surface-backdrop";
import { redirectIfArchivingActiveWorkspace } from "@/utils/sidebar-workspace-archive-redirect";
import { useWorkspaceArchive } from "@/workspace/use-workspace-archive";
import { useSidebarWorkspaceRename } from "@/workspace-rename";
import {
  useIsSidebarRowSelected,
  useSidebarModelStores,
  useSidebarRowShortcut,
  useSidebarWorkspaceEntry,
} from "./model-provider";
import { useIsNearRow } from "./near-rows-context";
import { useSidebarDragPressGuard } from "./sidebar-drag-sequence";
import { useSidebarWorkspaceSwitch } from "./sidebar-workspace-switch-context";
import type { SidebarRowPlacement } from "./types";

export interface SidebarWorkspaceRowProps {
  row: SidebarRowPlacement;
  onToggleWorkspacePin: ToggleSidebarWorkspacePin;
  reserveIdleStatusIndicatorSpace?: boolean;
  draggable?: boolean;
  isDragging?: boolean;
}

/**
 * The one live sidebar workspace row used across every placement (pinned, project, no-project,
 * status, flat, promoted overflow leaders, and collapsed peeks). Subscribes to its own entry via
 * `entriesStore` and keeps active selection / shortcut badge subscriptions inside
 * `SidebarWorkspaceRowInner` so selection switches never re-run outer row action hooks.
 */
export const SidebarWorkspaceRow = memo(function SidebarWorkspaceRow({
  row,
  onToggleWorkspacePin,
  reserveIdleStatusIndicatorSpace = true,
  draggable = false,
  isDragging = false,
}: SidebarWorkspaceRowProps) {
  const workspace = useSidebarWorkspaceEntry(row.key);
  const isNear = useIsNearRow(row.key);
  if (!workspace) return null;
  if (!isNear) return <View style={styles.farRow} />;
  return (
    <SidebarWorkspaceRowBound
      row={row}
      workspace={workspace}
      onToggleWorkspacePin={onToggleWorkspacePin}
      reserveIdleStatusIndicatorSpace={reserveIdleStatusIndicatorSpace}
      draggable={draggable}
      isDragging={isDragging}
    />
  );
});

function SidebarWorkspaceRowBound({
  row,
  workspace,
  onToggleWorkspacePin,
  reserveIdleStatusIndicatorSpace,
  draggable,
  isDragging,
}: SidebarWorkspaceRowProps & {
  workspace: SidebarWorkspaceEntry;
  reserveIdleStatusIndicatorSpace: boolean;
  draggable: boolean;
  isDragging: boolean;
}) {
  const { hostBadge, project, canPin, nestingDepth, childWorkspaceCount } = row;
  const leadingProjectName = project?.name ?? null;
  const leadingProjectIconDataUri = project?.icon ?? null;

  const stores = useSidebarModelStores();
  const { t } = useTranslation();
  const toast = useToast();
  const { openWorkspace } = useSidebarWorkspaceSwitch();
  const [isHidingWorkspace, setIsHidingWorkspace] = useState(false);
  const rename = useSidebarWorkspaceRename(workspace);

  const handleOpen = useCallback(() => {
    openWorkspace({ serverId: workspace.serverId, workspaceId: workspace.workspaceId });
  }, [openWorkspace, workspace.serverId, workspace.workspaceId]);

  const redirectAfterArchive = useCallback(() => {
    redirectIfArchivingActiveWorkspace({
      serverId: workspace.serverId,
      workspaceId: workspace.workspaceId,
      activeWorkspaceSelection: stores.selectionStore.getEffectiveSelection(),
    });
  }, [stores, workspace.serverId, workspace.workspaceId]);

  const archiveController = useWorkspaceArchive({
    serverId: workspace.serverId,
    workspaceId: workspace.workspaceId,
    workspaceKind: workspace.workspaceKind,
    workspaceDirectory: workspace.workspaceDirectory,
    name: workspace.name,
    diffStat: workspace.diffStat,
    onArchiveStarted: redirectAfterArchive,
    onSetHiding: setIsHidingWorkspace,
  });
  const isArchiving =
    workspace.archivingAt !== null || isHidingWorkspace || archiveController.isConfirming;
  const showArchiveIndicator =
    workspace.archivingAt !== null || archiveController.isShowingArchiveIndicator;

  const handleArchive = useCallback(() => {
    if (isArchiving) return;
    archiveController.archive();
  }, [archiveController, isArchiving]);

  const handleSelectWorkspace = useCallback(() => {
    useSidebarSelectionStore.getState().enter(workspace.workspaceKey);
  }, [workspace.workspaceKey]);

  const clipboard = useWorkspaceClipboardActions();
  const handleCopyPath = useCallback(() => {
    clipboard.copyPath(workspace);
  }, [clipboard, workspace]);

  const handleCopyBranchName = useCallback(() => {
    clipboard.copyBranchName(workspace);
  }, [clipboard, workspace]);

  const isPinned = workspace.pinnedAt != null;
  const handleTogglePin = useCallback(() => {
    onToggleWorkspacePin(workspace);
  }, [onToggleWorkspacePin, workspace]);
  const onTogglePin = canPin ? handleTogglePin : undefined;

  const archiveShortcutKeys = useShortcutKeys("paseo/workspace.archive");
  const { hasClearableAttention, canMarkUnread, clearAttention, markUnread } =
    useWorkspaceReadState({
      serverId: workspace.serverId,
      workspaceId: workspace.workspaceId,
      statusBucket: workspace.statusBucket,
    });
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

  const resolveThreadChat = useCallback(() => {
    const agentId = readThreadRootAgentId(workspace.serverId, workspace.workspaceId);
    return agentId ? { serverId: workspace.serverId, agentId } : null;
  }, [workspace.serverId, workspace.workspaceId]);
  const chatRename = useChatRename(
    resolveThreadChat,
    `sidebar-workspace-rename-chat-modal-${workspace.workspaceKey}`,
  );
  const importSession = useChatMenuImportSession({
    serverId: workspace.serverId,
    cwd: workspace.workspaceDirectory,
    workspaceId: workspace.workspaceId,
  });

  // After a failed handover the archive asks again, so it is not "now".
  const archiveLabel =
    workspace.archiveSaveStatus === "failed" && workspace.archiveHandoverDone == null
      ? t("saveBeforeArchive.archiveNow")
      : t("sidebar.workspace.actions.archive");
  const menuActions = useMemo<SidebarWorkspaceMenuActions>(
    () => ({
      archiveLabel,
      archiveStatus: showArchiveIndicator ? "pending" : "idle",
      archivePendingLabel: t("sidebar.workspace.actions.archiving"),
      onSelectWorkspace: handleSelectWorkspace,
      onArchive: handleArchive,
      onCopyBranchName: workspace.currentBranch ? handleCopyBranchName : undefined,
      onCopyPath: handleCopyPath,
      onRename: rename.begin,
      onRenameChat: chatRename.begin,
      onImportSession: workspace.workspaceDirectory ? importSession.open : undefined,
      onMarkAsRead: hasClearableAttention ? handleMarkAsRead : undefined,
      onMarkAsUnread: canMarkUnread ? handleMarkAsUnread : undefined,
      archiveShortcutKeys,
      isPinned,
      onTogglePin,
    }),
    [
      archiveLabel,
      archiveShortcutKeys,
      canMarkUnread,
      chatRename.begin,
      handleArchive,
      handleCopyBranchName,
      handleCopyPath,
      handleMarkAsRead,
      handleMarkAsUnread,
      handleSelectWorkspace,
      hasClearableAttention,
      importSession.open,
      isPinned,
      onTogglePin,
      rename.begin,
      showArchiveIndicator,
      t,
      workspace.currentBranch,
      workspace.workspaceDirectory,
    ],
  );

  return (
    <>
      <SidebarWorkspaceRowInner
        workspace={workspace}
        hostBadge={hostBadge}
        leadingProjectName={leadingProjectName}
        leadingProjectIconDataUri={leadingProjectIconDataUri}
        onPress={handleOpen}
        isArchiving={isArchiving}
        showArchiveIndicator={showArchiveIndicator}
        rowMenuActions={menuActions}
        titleEditor={rename.titleEditor}
        reserveIdleStatusIndicatorSpace={reserveIdleStatusIndicatorSpace}
        draggable={draggable}
        isDragging={isDragging}
        nestingDepth={nestingDepth}
      />
      {rename.modal}
      {chatRename.modal}
      {importSession.sheet}
      <SidebarThreadChildren
        serverId={workspace.serverId}
        workspaceId={workspace.workspaceId}
        workspaceKey={workspace.workspaceKey}
        indentLevel={nestingDepth + 1}
        childWorkspaceCount={childWorkspaceCount}
        workspaceActions={menuActions}
        openInFileManagerPath={workspace.workspaceDirectory}
      />
    </>
  );
}

interface SidebarWorkspaceRowInnerProps {
  workspace: SidebarWorkspaceEntry;
  hostBadge: HostBadgeModel | null;
  leadingProjectName: string | null;
  leadingProjectIconDataUri: string | null;
  onPress: () => void;
  isArchiving: boolean;
  showArchiveIndicator: boolean;
  rowMenuActions: SidebarWorkspaceMenuActions;
  titleEditor?: ReactNode;
  reserveIdleStatusIndicatorSpace?: boolean;
  draggable: boolean;
  isDragging: boolean;
  /** Fork: indent level under the parent thread row; 0 for a top-level row. */
  nestingDepth: number;
}

function SidebarWorkspaceRowInner({
  workspace,
  hostBadge,
  leadingProjectName,
  leadingProjectIconDataUri,
  onPress,
  isArchiving,
  showArchiveIndicator,
  rowMenuActions,
  titleEditor = null,
  reserveIdleStatusIndicatorSpace = true,
  draggable,
  isDragging,
  nestingDepth,
}: SidebarWorkspaceRowInnerProps) {
  const { t } = useTranslation();
  const selected = useIsSidebarRowSelected(workspace.workspaceKey);
  const shortcutNumber = useSidebarRowShortcut(workspace.workspaceKey);
  const showShortcutBadge = shortcutNumber !== null;
  // The archive shortcut only acts on the selected row, so only that row's menu shows it.
  const menuActions = useMemo<SidebarWorkspaceMenuActions>(
    () => (selected ? rowMenuActions : { ...rowMenuActions, archiveShortcutKeys: null }),
    [rowMenuActions, selected],
  );
  const isTouchPlatform = useRevealsWithoutHover();
  const isCompact = useIsCompactFormFactor();
  const showsServiceStatus = showsSidebarServiceStatus && !isCompact;
  const [isHighlighted, setIsHighlighted] = useState(false);
  const isSelectionMode = useIsSidebarSelectionMode();
  const isBulkSelected = useIsWorkspaceBulkSelected(workspace.workspaceKey);
  const trailing = useSidebarWorkspaceTrailing();
  const isEditingTitle = titleEditor !== null;
  const disableDrag = isEditingTitle || isSelectionMode;

  const {
    didDragRef,
    onPressIn: clearDidDrag,
    consumeDidDrag,
  } = useSidebarDragPressGuard(isDragging);
  const asker = useRowAsker({
    workspace,
    selected,
    enabled: !isSelectionMode && !isEditingTitle && !showArchiveIndicator,
    consumeDidDrag,
    onPressIn: clearDidDrag,
  });
  const askerLabel = asker ? rowAskerLabel(asker) : null;

  const {
    onPress: handleNavigatePress,
    onPressIn: handleNavigatePressIn,
    delayPressIn,
    feedback,
  } = useWorkspaceRowPress({
    didLongPressRef: didDragRef,
    onPress,
    selected,
  });

  const { onPress: handleRowPress, onPressIn: handleRowPressIn } = useWorkspaceSelectionPress({
    workspaceKey: workspace.workspaceKey,
    onNavigate: handleNavigatePress,
    onNavigatePressIn: handleNavigatePressIn,
    onPressIn: clearDidDrag,
  });

  const serviceSummary = showsServiceStatus
    ? selectWorkspaceServiceSummary(workspace.scripts)
    : null;
  const sidebarSurface = useSidebarSurface();
  const hasArtBehind = useArtBehindSidebar();
  const restBackdrop = useSidebarSurfaceBackdrops().base;
  const surfaceStyles = useSidebarSurfaceStyles();
  const rowSelected = isSelectionMode ? isBulkSelected : selected;
  const lastOpen = useIsProjectLastOpenRow(workspace, selected);
  // Fork: the web marks the open chat as the current page: `aria-selected` is not allowed on a
  // button. Native keeps the selected state, which screen readers announce.
  const accessibilityState = useMemo(() => {
    if (isSelectionMode) return { checked: isBulkSelected };
    return platformIsWeb ? undefined : { selected };
  }, [isSelectionMode, isBulkSelected, selected]);
  // Fork: desktop rows carry a grip on hover or focus; see the project header.
  const gripLabel = t("sidebar.workspace.reorderRow", { name: workspace.name });
  const dropdownOpenInFileManagerPath = workspace.workspaceDirectory ?? workspace.projectRootPath;

  return (
    <SidebarWorkspaceRowFrame
      workspace={workspace}
      isDragging={isDragging}
      isEditingTitle={isEditingTitle}
      isSelectionMode={isSelectionMode}
      showArchiveIndicator={showArchiveIndicator}
    >
      {({ isHovered, contextMenuOpen, onContextMenuOpenChange, hoverHandlers }) => {
        const showShortcut = showShortcutBadge && shortcutNumber !== null;
        const backdrop = getSidebarRowBackdrop({
          surface: sidebarSurface,
          isDragging,
          isHighlighted,
          selected: rowSelected,
          isHovered,
        });
        const {
          trailingPresentation,
          showKebab: showKebabInSlot,
          showArchiveButton,
          showArchivingSpinner,
          showScrim,
          renderSlot,
          reserveSlotWidth,
        } = resolveTrailingActionVisibility({
          workspace,
          trailing,
          hasArchiveAction: Boolean(menuActions.onArchive),
          isHovered,
          isTouchPlatform,
          showShortcut,
          isSelectionMode,
          showArchiveIndicator,
          isSeeThrough: hasArtBehind && backdrop === "canvasSidebar",
        });
        const restingBackdrop = getSidebarRowBackdrop({
          surface: sidebarSurface,
          isDragging,
          selected: rowSelected,
          isHovered,
        });
        const workspaceRowStyle = getSidebarWorkspaceRowStyle({
          isDragging,
          nestingDepth,
          fillStyle:
            restingBackdrop === restBackdrop ? undefined : getSidebarBackdropStyle(restingBackdrop),
        });
        const rowNode = (
          <View style={styles.workspaceRowContainer} {...hoverHandlers}>
            <SidebarWorkspaceContextMenu
              contextMenuOpen={contextMenuOpen}
              onContextMenuOpenChange={onContextMenuOpenChange}
              workspace={workspace}
              leadingProjectName={leadingProjectName}
              hostBadgeLabel={hostBadge?.label}
              serviceSummary={serviceSummary}
              askerLabel={askerLabel}
              actions={menuActions}
              openInFileManagerPath={workspace.workspaceDirectory}
              disabled={isArchiving}
              enabled={!isEditingTitle && !isSelectionMode}
              aria-current={!isSelectionMode && selected && platformIsWeb ? "page" : undefined}
              aria-checked={isSelectionMode ? isBulkSelected : undefined}
              accessibilityRole={isSelectionMode ? "checkbox" : "button"}
              accessibilityState={accessibilityState}
              style={workspaceRowStyle}
              highlightStyle={isEditingTitle ? undefined : surfaceStyles.selected}
              onHighlightChange={setIsHighlighted}
              delayPressIn={delayPressIn}
              onPressIn={isEditingTitle ? undefined : handleRowPressIn}
              onPress={isEditingTitle ? undefined : handleRowPress}
              testID={`sidebar-workspace-row-${workspace.workspaceKey}`}
            >
              <SidebarWorkspaceRowContent
                workspace={workspace}
                hostBadge={hostBadge}
                leadingProjectName={leadingProjectName}
                leadingProjectIconDataUri={leadingProjectIconDataUri}
                serviceSummary={serviceSummary}
                asker={asker}
                backdrop={backdrop}
                isHovered={isHovered}
                isLoading={false}
                showArchiveIndicator={showArchiveIndicator}
                isSelectionMode={isSelectionMode}
                isBulkSelected={isBulkSelected}
                shortcutNumber={shortcutNumber}
                showShortcutBadge={showShortcutBadge}
                reserveIdleStatusIndicatorSpace={reserveIdleStatusIndicatorSpace}
                lastOpen={lastOpen && !isSelectionMode}
                titleEditor={titleEditor}
              >
                {renderSlot ? (
                  <SidebarWorkspaceActionSlot
                    workspace={workspace}
                    backdrop={backdrop}
                    trailing={trailing}
                    trailingPresentation={trailingPresentation}
                    showKebab={showKebabInSlot}
                    showArchiveButton={showArchiveButton}
                    showArchivingSpinner={showArchivingSpinner}
                    showScrim={showScrim}
                    reserveSlotWidth={reserveSlotWidth}
                    menuActions={menuActions}
                    openInFileManagerPath={dropdownOpenInFileManagerPath}
                  />
                ) : null}
              </SidebarWorkspaceRowContent>
              {feedback}
            </SidebarWorkspaceContextMenu>
            {draggable && !isCompact && !disableDrag ? (
              <SidebarRowGrip
                rowHovered={isHovered}
                dragging={isDragging}
                accessibilityLabel={gripLabel}
                testID={`sidebar-workspace-grip-${workspace.workspaceKey}`}
              />
            ) : null}
          </View>
        );
        return draggable ? (
          <DragHandle variant="container" disabled={disableDrag}>
            {rowNode}
          </DragHandle>
        ) : (
          rowNode
        );
      }}
    </SidebarWorkspaceRowFrame>
  );
}

function SidebarWorkspaceActionSlot({
  workspace,
  backdrop,
  trailing,
  trailingPresentation,
  showKebab,
  showArchiveButton,
  showArchivingSpinner,
  showScrim,
  reserveSlotWidth,
  menuActions,
  openInFileManagerPath,
}: {
  workspace: SidebarWorkspaceEntry;
  backdrop: SidebarSurfaceBackdrop;
  trailing: SidebarWorkspaceTrailing;
  trailingPresentation: SidebarWorkspaceTrailingPresentation;
  showKebab: boolean;
  showArchiveButton: boolean;
  showArchivingSpinner: boolean;
  showScrim: boolean;
  reserveSlotWidth: SidebarWorkspaceTrailingSlotReservation;
  menuActions: SidebarWorkspaceMenuActions;
  openInFileManagerPath?: string | null;
}) {
  const kebab = useOpenKebabMenuVisibility(showKebab);
  const { onArchive } = menuActions;
  return (
    <SidebarWorkspaceTrailingActionSlot reserveWidth={reserveSlotWidth}>
      <SidebarWorkspaceTrailingActionBase presentation={trailingPresentation}>
        <SidebarWorkspaceTrailingContent
          workspace={workspace}
          trailing={trailing}
          backdrop={backdrop}
        />
      </SidebarWorkspaceTrailingActionBase>
      <SidebarWorkspaceTrailingActionOverlay
        visible={kebab.showKebab}
        scrimBackdrop={showScrim ? backdrop : undefined}
        workspaceKey={workspace.workspaceKey}
        serverId={onArchive ? workspace.serverId : undefined}
        workspaceId={onArchive ? workspace.workspaceId : undefined}
        onArchiveButtonPress={showArchiveButton ? onArchive : undefined}
        showArchiveIndicator={showArchivingSpinner}
      >
        {kebab.showKebab && onArchive ? (
          <SidebarWorkspaceMenu
            {...kebab.menuProps}
            workspace={workspace}
            actions={menuActions}
            openInFileManagerPath={openInFileManagerPath}
          />
        ) : null}
      </SidebarWorkspaceTrailingActionOverlay>
    </SidebarWorkspaceTrailingActionSlot>
  );
}

function getSidebarWorkspaceRowStyle({
  isDragging,
  nestingDepth,
  fillStyle,
}: {
  isDragging: boolean;
  nestingDepth: number;
  fillStyle: ViewStyle | undefined;
}) {
  return [
    styles.workspaceRow,
    nestingDepth > 0 && sidebarWorkspaceRowStyles.rowNested(nestingDepth),
    fillStyle,
    isDragging && styles.workspaceRowDragging,
  ];
}

const styles = StyleSheet.create((theme) => {
  const metrics = sidebarMetrics(theme.fontSize.base);
  return {
    farRow: {
      height: metrics.rowHeight,
      marginBottom: metrics.itemGap,
    },
    workspaceRowContainer: {
      position: "relative",
    },
    workspaceRow: {
      minHeight: metrics.rowHeight,
      marginBottom: metrics.itemGap,
      paddingVertical: metrics.rowPadding,
      paddingLeft: theme.spacing[2],
      paddingRight: SIDEBAR_CONTENT_END_INSET,
      borderRadius: theme.borderRadius.lg,
      flexDirection: "column",
      alignItems: "stretch",
      justifyContent: "center",
      gap: theme.spacing[1],
      userSelect: "none",
    },
    workspaceRowDragging: {
      borderWidth: 1,
      borderColor: theme.colors.border,
      transform: [{ scale: 1.02 }],
      zIndex: 3,
      ...theme.shadow.md,
    },
  };
});
