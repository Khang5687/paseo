import equal from "fast-deep-equal";
import { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { SidebarGroupToggleRow } from "@/components/sidebar/sidebar-group-toggle-row";
import { sidebarWorkspaceRowStyles } from "@/components/sidebar/sidebar-workspace-row-content";
import { PressHighlight } from "@/components/ui/press-highlight";
import { isWeb } from "@/constants/platform";
import { useRevealsWithoutHover } from "@/hooks/hover-reveal";
import { useCopyAgentId } from "@/hooks/use-copy-agent-id";
import { SidebarThreadChildMenu } from "@/components/sidebar/sidebar-thread-child-menu";
import type { SidebarWorkspaceMenuActions } from "@/components/sidebar/sidebar-workspace-menu";
import { useChatRename } from "@/chat-menu/rename-chat";
import { useOpenKebabMenuVisibility } from "@/components/ui/use-open-kebab-menu-visibility";
import { useArchiveSubagent } from "@/subagents/use-archive-subagent";
import { SidebarWorkspaceIconButton } from "@/components/sidebar/sidebar-workspace-icon-button";
import { renderCopyAgentIdIcon } from "@/components/sidebar/sidebar-workspace-copy-agent-id-button";
import { WorkspaceTabIcon } from "@/screens/workspace/workspace-tab-presentation";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { useSessionStore } from "@/stores/session-store";
import { useProviderSubagentStore } from "@/subagents/provider-store";
import {
  createThreadProviderRowsSelector,
  toSubagentRow,
  type SubagentRow,
} from "@/subagents/select";
import { buildThreadChildTree } from "@/subagents/thread-children";
import { useArchiveFinishedThread } from "@/subagents/use-archive-finished";
import { confirmArchive } from "@/utils/archive-confirm";
import { SidebarThreadChildrenMenu } from "@/components/sidebar/sidebar-thread-children-menu";
import { useSubagentRowPresentation } from "@/subagents/track";
import { bySizing } from "@/components/ui/control-geometry";
import { sidebarMetrics } from "@/components/sidebar/sidebar-metrics";
import {
  type SidebarSurfaceBackdrop,
  type SidebarSurfaceBackdrops,
  useSidebarSurfaceBackdrops,
  useSidebarSurfaceStyles,
} from "@/components/sidebar-surface";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { prepareWorkspaceTab } from "@/utils/workspace-navigation";
import { useChatNoteBadge } from "@/notes/chat-badges-store";
import { chatNoteBadgeLabels, SidebarNoteBadge } from "@/components/sidebar/sidebar-note-badge";

const EMPTY_AGENT_IDS: string[] = [];
/** Nesting past this depth stops indenting, so rows keep their width on a phone. */
const MAX_TREE_INDENT_DEPTH = 2;

/**
 * The subagents that live inside one thread row: a fold row ("3 subagents") and, unfolded, one row
 * per same-workspace subagent and provider subagent. Subagent workspaces nest as rows of their own
 * right after this block and fold with it, so the count covers them too.
 *
 * Everything here reads state the client already holds. Provider subagents appear once their
 * parent was listed (opening the parent) or announced one live; nothing is fetched for the sidebar.
 */
export const SidebarThreadChildren = memo(function SidebarThreadChildren({
  serverId,
  workspaceId,
  workspaceKey,
  indentLevel,
  childWorkspaceCount,
  workspaceActions,
  openInFileManagerPath,
}: {
  serverId: string;
  workspaceId: string;
  workspaceKey: string;
  /** The indent step of the child rows: one past the thread row's own. */
  indentLevel: number;
  /** Subagent workspace rows under this thread row, folded or not. */
  childWorkspaceCount: number;
  /** The thread row's menu actions: a subagent's menu shows the thread's Workspace rows. */
  workspaceActions: SidebarWorkspaceMenuActions;
  openInFileManagerPath: string | null | undefined;
}) {
  const { t } = useTranslation();
  const thread = useSessionStore((state) =>
    state.sessions[serverId]?.threadAgents.get(workspaceId),
  );
  const supported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.providerSubagents === true,
  );
  const nestingSupported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.providerSubagentNesting === true,
  );
  const agentIds = thread?.agentIds ?? EMPTY_AGENT_IDS;
  const selectProviderRows = useMemo(
    () => createThreadProviderRowsSelector({ serverId, agentIds, supported, nestingSupported }),
    [agentIds, nestingSupported, serverId, supported],
  );
  const providerRows = useStoreWithEqualityFn(useProviderSubagentStore, selectProviderRows, equal);
  const nodes = useMemo(
    () =>
      buildThreadChildTree({
        children: (thread?.children ?? []).map((agent) => ({
          row: toSubagentRow(agent),
          parentAgentId: agent.parentAgentId,
        })),
        providerRows,
      }),
    [providerRows, thread],
  );
  const rows = useMemo(() => nodes.map((node) => node.row), [nodes]);
  const childAgentIds = useMemo(
    () => new Set((thread?.children ?? []).map((agent) => agent.id)),
    [thread],
  );
  const archiveFinishedThread = useArchiveFinishedThread({
    serverId,
    agentIds: childAgentIds,
    rows,
  });
  const { archiveFinished } = archiveFinishedThread;
  const finishedCount = archiveFinishedThread.eligibleCount;
  const handleArchiveFinished = useCallback(() => {
    void (async () => {
      if (await confirmArchive({ subject: "finishedSubagents", count: finishedCount })) {
        await archiveFinished();
      }
    })();
  }, [archiveFinished, finishedCount]);
  const kebab = useOpenKebabMenuVisibility(false);
  const expanded = useSidebarCollapsedSectionsStore((state) =>
    state.expandedThreadKeys.has(workspaceKey),
  );
  const toggleThreadExpanded = useSidebarCollapsedSectionsStore(
    (state) => state.toggleThreadExpanded,
  );
  const handleToggle = useCallback(
    () => toggleThreadExpanded(workspaceKey),
    [toggleThreadExpanded, workspaceKey],
  );

  const archiveFinishedStatus = archiveFinishedThread.status;
  const showBulkMenu = finishedCount > 0 || archiveFinishedStatus.kind === "failed";
  const bulkMenu = useMemo(
    () =>
      showBulkMenu ? (
        <SidebarThreadChildrenMenu
          {...kebab.menuProps}
          workspaceKey={workspaceKey}
          finishedCount={finishedCount}
          status={archiveFinishedStatus}
          onArchiveFinished={handleArchiveFinished}
        />
      ) : null,
    [
      archiveFinishedStatus,
      finishedCount,
      handleArchiveFinished,
      kebab.menuProps,
      showBulkMenu,
      workspaceKey,
    ],
  );

  const count = rows.length + childWorkspaceCount;
  if (count === 0) {
    return null;
  }
  return (
    <>
      <SidebarGroupToggleRow
        expanded={expanded}
        onPress={handleToggle}
        label={t(count === 1 ? "subagents.pillLabelOne" : "subagents.pillLabelMany", { count })}
        indentLevel={indentLevel}
        testID={`sidebar-thread-children-toggle-${workspaceKey}`}
        trailing={bulkMenu}
      />
      {expanded
        ? nodes.map((node) => (
            <SidebarThreadChildRow
              key={`${node.row.kind}:${node.row.id}`}
              serverId={serverId}
              workspaceId={workspaceId}
              row={node.row}
              indentLevel={indentLevel + Math.min(node.depth, MAX_TREE_INDENT_DEPTH)}
              workspaceActions={workspaceActions}
              openInFileManagerPath={openInFileManagerPath}
            />
          ))
        : null}
    </>
  );
});

const SidebarThreadChildRow = memo(function SidebarThreadChildRow({
  serverId,
  workspaceId,
  row,
  indentLevel,
  workspaceActions,
  openInFileManagerPath,
}: {
  serverId: string;
  workspaceId: string;
  row: SubagentRow;
  indentLevel: number;
  workspaceActions: SidebarWorkspaceMenuActions;
  openInFileManagerPath: string | null | undefined;
}) {
  const { t } = useTranslation();
  const presentation = useSubagentRowPresentation(row, serverId);
  const label =
    presentation.titleState === "loading" ? t("common.states.loading") : presentation.label;
  // Only a Paseo sub-agent is a chat notes can be made on; a provider sub-agent is a transcript.
  const noteAgentId = row.kind === "paseo" ? row.address.agentId : null;
  const noteAgentIds = useMemo(
    () => (noteAgentId ? [noteAgentId] : EMPTY_AGENT_IDS),
    [noteAgentId],
  );
  const noteBadge = useChatNoteBadge(serverId, noteAgentIds);
  const copyAgentId = useCopyAgentId();
  const isTouch = useRevealsWithoutHover();
  const surfaceBackdrops = useSidebarSurfaceBackdrops();
  const surfaceStyles = useSidebarSurfaceStyles();
  const handleCopyAgentId = useCallback(() => {
    if (!noteAgentId) return;
    void copyAgentId(
      noteAgentId,
      t("sidebar.workspace.toasts.agentIdCopied", { id: noteAgentId.slice(0, 7) }),
    );
  }, [copyAgentId, noteAgentId, t]);
  const archiveSubagent = useArchiveSubagent();
  const handleArchive = useCallback(() => {
    archiveSubagent({ serverId, agentId: row.id });
  }, [archiveSubagent, row.id, serverId]);
  const kebab = useOpenKebabMenuVisibility(false);
  // Here, not in the menu: the menu unmounts when the hover ends, and the dialog must outlive it.
  const resolveChat = useCallback(
    () => (noteAgentId ? { serverId, agentId: noteAgentId } : null),
    [noteAgentId, serverId],
  );
  const chatRename = useChatRename(resolveChat, `sidebar-thread-child-rename-modal-${row.id}`);
  const accessibilityLabel = [label, ...chatNoteBadgeLabels(noteBadge, t)].join(", ");
  const handlePress = useCallback(() => {
    if (row.kind === "paseo") {
      navigateToAgent(row.address);
      return;
    }
    // A provider subagent is read-only: it opens its transcript as a tab in the thread it ran in.
    prepareWorkspaceTab({
      serverId,
      workspaceId,
      target: { kind: "provider_subagent", parentAgentId: row.parentAgentId, subagentId: row.id },
    });
    navigateToWorkspace({ serverId, workspaceId });
  }, [row, serverId, workspaceId]);
  const rowStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.row,
      sidebarWorkspaceRowStyles.rowNested(indentLevel),
      hovered && !pressed && surfaceStyles.hover,
      pressed && styles.rowPressed,
    ],
    [indentLevel, surfaceStyles.hover],
  );

  return (
    <>
      <PressHighlight
        accessibilityRole={isWeb ? undefined : "button"}
        accessibilityLabel={accessibilityLabel}
        onPress={handlePress}
        style={rowStyle}
        highlightStyle={styles.rowPressed}
        testID={`sidebar-thread-child-${row.kind}-${row.id}`}
      >
        {({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => {
          const showActions = kebab.showKebab || hovered || isTouch;
          return (
            <>
              <WorkspaceTabIcon
                presentation={presentation}
                backdrop={rowBackdrop(surfaceBackdrops, hovered, pressed)}
              />
              <Text style={styles.label} numberOfLines={isTouch ? 2 : 1}>
                {label}
              </Text>
              <SidebarNoteBadge badge={noteBadge} />
              {noteAgentId && showActions ? (
                <View style={styles.rowAction}>
                  {isTouch ? null : (
                    <SidebarWorkspaceIconButton
                      renderIcon={renderCopyAgentIdIcon}
                      label={t("sidebar.workspace.actions.copyAgentId")}
                      onPress={handleCopyAgentId}
                      testID={`sidebar-thread-child-copy-agent-id-${row.id}`}
                    />
                  )}
                  <SidebarThreadChildMenu
                    {...kebab.menuProps}
                    serverId={serverId}
                    workspaceId={workspaceId}
                    agentId={noteAgentId}
                    workspaceActions={workspaceActions}
                    openInFileManagerPath={openInFileManagerPath}
                    onRenameChat={chatRename.begin}
                    onArchive={handleArchive}
                  />
                </View>
              ) : null}
            </>
          );
        }}
      </PressHighlight>
      {chatRename.modal}
    </>
  );
});

function rowBackdrop(
  sidebar: SidebarSurfaceBackdrops,
  hovered = false,
  pressed: boolean,
): SidebarSurfaceBackdrop {
  if (pressed) return "surface2";
  return hovered ? sidebar.hover : sidebar.base;
}

const styles = StyleSheet.create((theme) => {
  const metrics = sidebarMetrics(theme.fontSize.base);
  return {
    // Kept in step with the fold row in sidebar-group-toggle-row.tsx, which takes the workspace
    // row's geometry; a child row is a shorter workspace row with an agent icon.
    row: {
      minHeight: metrics.rowHeight,
      marginBottom: metrics.itemGap,
      paddingVertical: metrics.rowPadding,
      paddingRight: theme.spacing[3],
      borderRadius: theme.borderRadius.lg,
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[2],
      userSelect: "none",
    },
    rowPressed: {
      backgroundColor: theme.colors.surface2,
    },
    rowAction: {
      marginLeft: "auto",
      // The kebab's touch box is taller than the title line; without this it would grow the row.
      marginVertical: bySizing({ touch: -6, pointer: 0 }),
      flexDirection: "row",
      alignItems: "center",
    },
    label: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.base,
      minWidth: 0,
      flexShrink: 1,
    },
  };
});
