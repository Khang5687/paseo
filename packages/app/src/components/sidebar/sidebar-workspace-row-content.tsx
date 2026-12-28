import {
  sidebarMetrics,
  TRAILING_TEXT_END_MARGIN,
  TRAILING_TEXT_OVERHANG,
} from "@/components/sidebar/sidebar-metrics";
import { memo, useMemo, useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Text, View, type PointerEvent, type ViewStyle } from "react-native";
import { textLine } from "@/styles/text-line";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Check from "lucide-react-native/icons/check";
import CircleAlert from "lucide-react-native/icons/circle-alert";
import CircleChevronRight from "lucide-react-native/icons/circle-chevron-right";
import Folder from "lucide-react-native/icons/folder";
import FolderGit2 from "lucide-react-native/icons/folder-git-2";
import Hourglass from "lucide-react-native/icons/hourglass";
import Monitor from "lucide-react-native/icons/monitor";
import PencilLine from "lucide-react-native/icons/pencil-line";
import { archivedMarkStyles, archivedRowRecedes } from "@/components/archived-mark";
import { bySizing } from "@/components/ui/control-geometry";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { OpenRowAnchor } from "@/components/sidebar/open-row-anchor";
import { ProjectStatusIndicator } from "@/components/sidebar/project-leading-visual";
import { RowAskerMark, type RowAsker } from "@/components/sidebar/row-asker";

import { useSidebarSurfaceBackdrops } from "@/components/sidebar-surface";
import { knockoutRing, type SidebarSurfaceBackdrop } from "@/styles/surface-backdrop";
import {
  WorkspaceMetaRow,
  type WorkspaceServiceSummary,
} from "@/components/sidebar/workspace-meta-row";
import { WorkspaceHoverCard } from "@/components/workspace-hover-card";
import { isHoverPointer } from "@/components/ui/menu/menu-pointer";
import { useRevealsWithoutHover } from "@/hooks/hover-reveal";
import type { HostBadgeModel } from "@/hosts/appearance";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import {
  hasSidebarWorkspaceTrailing,
  type SidebarWorkspaceTrailing,
} from "@/components/sidebar/workspace-trailing";
import { useAppSettings } from "@/hooks/use-settings";
import { useWorkspaceHasUnsentDraft } from "@/hooks/use-workspace-has-unsent-draft";
import { useWorkspaceNoteBadge } from "@/notes/chat-badges-store";
import { SidebarNoteBadge } from "@/components/sidebar/sidebar-note-badge";
import { useSidebarRowItems } from "@/components/sidebar/display-preferences/model";
import { WorkspaceHeartbeatCount } from "@/components/sidebar/workspace-heartbeat-count";
import { WorkspaceWaitingCount } from "@/components/sidebar/workspace-waiting-count";
import { WorkspaceArchiveSaveBadge } from "@/components/sidebar/workspace-archive-save-badge";
import { densityIconBox } from "@/styles/density";
import type { Theme } from "@/styles/theme";
import { getStatusDotColor, type StatusDotBucket } from "@/utils/status-dot-color";
import {
  STATUS_INDICATOR_ALERT_SIZE,
  STATUS_INDICATOR_DOT_SIZE,
  STATUS_INDICATOR_FILLED_DOT_SIZE,
} from "@/utils/status-indicator-geometry";
import { shouldRenderSyncedStatusLoader } from "@/utils/status-loader";
import { StatusRing } from "@/components/status-ring";
import { StatusWaitingRing } from "@/components/status-ring/waiting";
import { resolveSidebarWorkspacePrimaryLabel } from "@/components/sidebar/sidebar-workspace-title";
import { DensityIcon } from "@/components/ui/density-icon";
import { SCRIM_WIDTH, TrailingActionScrim } from "@/components/ui/trailing-action-scrim";
import { StatusBadge } from "@/components/ui/status-badge";
import {
  ARCHIVE_BUTTON_FOOTPRINT,
  KEBAB_TOUCH_SLOT_WIDTH,
  SidebarWorkspaceArchiveButton,
} from "@/components/sidebar/sidebar-workspace-menu";
import { SidebarWorkspaceCopyAgentIdButton } from "@/components/sidebar/sidebar-workspace-copy-agent-id-button";
import { useWorkspaceLabelDefinitions } from "@/workspace-labels";
import { useThreadRootAgentId } from "@/hooks/use-copy-agent-id";
import { HiddenFromAgentsMark } from "@/hidden-chats/hidden-chat-ui";
import { useIsChatHiddenFromAgents } from "@/hidden-chats/use-hidden-chat";

const needsInputColorMapping = (theme: Theme) => ({
  color: theme.colors.surface0,
  fill: getStatusDotColor({ theme, bucket: "needs_input" }) ?? undefined,
});
const needsCommandColorMapping = (theme: Theme) => ({
  color: theme.colors.surface0,
  fill: getStatusDotColor({ theme, bucket: "needs_command" }) ?? undefined,
});
const waitingColorMapping = (theme: Theme) => ({
  color: getStatusDotColor({ theme, bucket: "waiting" }) ?? undefined,
});
const checkedIconMapping = (theme: Theme) => ({
  color: theme.colors.accentForeground,
});
const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});

const ThemedCheck = withUnistyles(Check);
const ThemedCircleAlert = withUnistyles(CircleAlert);
const ThemedCircleChevronRight = withUnistyles(CircleChevronRight);
const ThemedHourglass = withUnistyles(Hourglass);
const ThemedPencilLine = withUnistyles(PencilLine);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);

// The copy-agent-id button leads the overlay's actions; the scrim widens by its pointer box and
// the gap after it.
const COPY_AGENT_ID_BUTTON_GAP = 2;
const COPY_AGENT_ID_BUTTON_FOOTPRINT = 18 + COPY_AGENT_ID_BUTTON_GAP;

export function SidebarWorkspaceRowFrame({
  workspace,
  isDragging = false,
  isEditingTitle = false,
  isSelectionMode = false,
  showArchiveIndicator = false,
  children,
}: {
  workspace: SidebarWorkspaceEntry;
  isDragging?: boolean;
  /** Hover would fade the kebab in over the title being edited and open the hover card. */
  isEditingTitle?: boolean;
  /** Hover cards would cover neighbouring rows while the user clicks through a selection. */
  isSelectionMode?: boolean;
  showArchiveIndicator?: boolean;
  children: (input: {
    isHovered: boolean;
    contextMenuOpen: boolean;
    onContextMenuOpenChange: (open: boolean) => void;
    hoverHandlers: {
      onPointerEnter: (event: PointerEvent) => void;
      onPointerLeave: (event: PointerEvent) => void;
    };
  }) => ReactNode;
}) {
  const revealsWithoutHover = useRevealsWithoutHover();
  const [isHovered, setIsHovered] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const handlePointerEnter = useCallback(
    (event: PointerEvent) => {
      if (!isHoverPointer(event)) return;
      if (!contextMenuOpen) setIsHovered(true);
    },
    [contextMenuOpen],
  );
  const handlePointerLeave = useCallback((event: PointerEvent) => {
    if (!isHoverPointer(event)) return;
    setIsHovered(false);
  }, []);
  const handleContextMenuOpenChange = useCallback((open: boolean) => {
    setContextMenuOpen(open);
    if (open) setIsHovered(false);
  }, []);
  const hoverHandlers = useMemo(
    () => ({ onPointerEnter: handlePointerEnter, onPointerLeave: handlePointerLeave }),
    [handlePointerEnter, handlePointerLeave],
  );
  const content = children({
    isHovered: isHovered && !contextMenuOpen && !isDragging && !isEditingTitle,
    contextMenuOpen,
    onContextMenuOpenChange: handleContextMenuOpenChange,
    hoverHandlers,
  });

  if (revealsWithoutHover) {
    return content;
  }

  return (
    <WorkspaceHoverCard
      workspace={workspace}
      prHint={workspace.prHint}
      isDragging={isDragging}
      disabled={contextMenuOpen || isEditingTitle || isSelectionMode || showArchiveIndicator}
    >
      {content}
    </WorkspaceHoverCard>
  );
}

/** What a row draws about its workspace, which an archived one can supply as well. */
export type SidebarWorkspaceRowSubject = Pick<
  SidebarWorkspaceEntry,
  | "workspaceKey"
  | "serverId"
  | "workspaceId"
  | "projectViewKey"
  | "name"
  | "currentBranch"
  | "statusBucket"
  | "workspaceKind"
  | "labels"
  | "waitingOn"
  | "heartbeatCount"
  | "prHint"
> &
  // What a live workspace reports about its work; an archived one has none of it.
  Partial<
    Pick<
      SidebarWorkspaceEntry,
      "isNew" | "waitingOnJob" | "nextRunAt" | "steps" | "paused" | "onHold" | "commandsOnly"
    >
  > &
  Partial<
    Pick<SidebarWorkspaceEntry, "archiveSaveStatus" | "archiveSaveReason" | "archiveHandoverDone">
  >;

// A selection checkbox while selecting, the project icon on rows that sit outside their project's
// group, and the workspace status otherwise. A workspace with no project has no icon to show.
function WorkspaceRowLeadingVisual({
  workspace,
  isSelectionMode,
  isBulkSelected,
  leadingProjectName,
  leadingProjectIconDataUri,
  backdrop,
  isLoading,
  isWaiting,
  hasUnsentDraft,
  isArchived,
  reserveIdleStatusIndicatorSpace,
}: {
  workspace: SidebarWorkspaceRowSubject;
  isSelectionMode: boolean;
  isBulkSelected: boolean;
  leadingProjectName: string | null;
  leadingProjectIconDataUri: string | null;
  backdrop: SidebarSurfaceBackdrop;
  isLoading: boolean;
  isWaiting: boolean;
  hasUnsentDraft: boolean;
  isArchived: boolean;
  reserveIdleStatusIndicatorSpace: boolean;
}) {
  if (isSelectionMode) {
    return (
      <WorkspaceSelectionCheckbox checked={isBulkSelected} workspaceKey={workspace.workspaceKey} />
    );
  }
  if (leadingProjectName && workspace.projectViewKey !== null) {
    return (
      <ProjectStatusIndicator
        iconDataUri={leadingProjectIconDataUri}
        displayName={leadingProjectName}
        projectViewKey={workspace.projectViewKey}
        statusBucket={workspace.statusBucket}
        commandsOnly={workspace.commandsOnly}
        backdrop={backdrop}
        hasUnsentDraft={hasUnsentDraft}
        loading={isLoading}
        waiting={isWaiting}
        archived={isArchived}
        testID={`sidebar-row-project-icon-${workspace.workspaceKey}`}
      />
    );
  }
  return (
    <WorkspaceStatusIndicator
      bucket={workspace.statusBucket}
      commandsOnly={workspace.commandsOnly}
      workspaceKind={workspace.workspaceKind}
      loading={isLoading}
      waiting={isWaiting}
      hasUnsentDraft={hasUnsentDraft}
      reserveIdleSpace={reserveIdleStatusIndicatorSpace}
    />
  );
}

// oxlint-disable-next-line complexity
export const SidebarWorkspaceRowContent = memo(function SidebarWorkspaceRowContent({
  workspace,
  hostBadge,
  leadingProjectName = null,
  leadingProjectIconDataUri = null,
  serviceSummary = null,
  asker = null,
  backdrop,
  isHovered,
  isLoading,
  isCreating = false,
  isArchived = false,
  showArchiveIndicator = false,
  isSelectionMode = false,
  isBulkSelected = false,
  shortcutNumber = null,
  showShortcutBadge = false,
  reserveIdleStatusIndicatorSpace = true,
  lastOpen = false,
  titleEditor = null,
  children,
}: {
  workspace: SidebarWorkspaceRowSubject;
  hostBadge?: HostBadgeModel | null;
  /** Hoisted rows use their project icon as the leading visual because no project row contains them. */
  leadingProjectName?: string | null;
  leadingProjectIconDataUri?: string | null;
  serviceSummary?: WorkspaceServiceSummary | null;
  /** The chat behind the asking mark, when the row has to say which one it is. */
  asker?: RowAsker | null;
  /** The row's current background, so the project status badge can knock out of it. */
  backdrop: SidebarSurfaceBackdrop;
  isHovered: boolean;
  isLoading: boolean;
  isCreating?: boolean;
  /** Marks the row of an archived workspace. Needs the project icon as its leading visual. */
  isArchived?: boolean;
  /** Dims the row's status, title, and metadata while keeping the trailing spinner crisp. */
  showArchiveIndicator?: boolean;
  isSelectionMode?: boolean;
  isBulkSelected?: boolean;
  shortcutNumber?: number | null;
  showShortcutBadge?: boolean;
  /** Keep the empty leading slot when the workspace has no active status. */
  reserveIdleStatusIndicatorSpace?: boolean;
  /** Marks the chat you last had open in this project (phone, one project shown). */
  lastOpen?: boolean;
  /** Takes the title's place, in a box exactly one title line tall, while renaming in place. */
  titleEditor?: ReactNode;
  children?: ReactNode;
}) {
  const {
    settings: { workspaceTitleSource },
  } = useAppSettings();
  const workspaceLabel = resolveSidebarWorkspacePrimaryLabel({ workspace, workspaceTitleSource });
  const hasUnsentDraft = useWorkspaceHasUnsentDraft(workspace);
  const noteBadge = useWorkspaceNoteBadge(workspace.serverId, workspace.workspaceId);
  // The workspace carries label names; their colors live in its host's catalog, so the row is
  // where the two meet — the meta line is handed finished definitions.
  const labels = useWorkspaceLabelDefinitions(workspace.serverId, workspace.labels);
  const isNew = workspace.isNew === true;
  const isTouch = useRevealsWithoutHover();
  // The working chat is blocked on a background job: an hourglass, not the moving ring.
  const isWaiting =
    workspace.statusBucket === "running" && (workspace.waitingOnJob ?? null) !== null;
  // The row stands for its thread's chat; a chat hidden from agents rests dimmer, with the eye.
  const threadAgentId = useThreadRootAgentId(workspace.serverId, workspace.workspaceId);
  const isHiddenFromAgents = useIsChatHiddenFromAgents(workspace.serverId, threadAgentId);
  const { titleStyle, leadingStyle, metaStyle } = useRowTextStyles({
    isHovered,
    isBulkSelected,
    isCreating,
    isNew,
    isArchived,
    isHiddenFromAgents,
    backdrop,
    isArchiving: showArchiveIndicator,
  });

  const leadingVisual = (
    <WorkspaceRowLeadingVisual
      workspace={workspace}
      isSelectionMode={isSelectionMode}
      isBulkSelected={isBulkSelected}
      leadingProjectName={leadingProjectName}
      leadingProjectIconDataUri={leadingProjectIconDataUri}
      backdrop={backdrop}
      isLoading={isLoading}
      isWaiting={isWaiting}
      hasUnsentDraft={hasUnsentDraft}
      isArchived={isArchived}
      reserveIdleStatusIndicatorSpace={reserveIdleStatusIndicatorSpace}
    />
  );
  return (
    <View style={styles.workspaceRowContent}>
      <OpenRowAnchor workspaceKey={workspace.workspaceKey} />
      <View style={styles.workspaceRowMain}>
        <View style={leadingStyle}>
          {asker ? <RowAskerMark asker={asker}>{leadingVisual}</RowAskerMark> : leadingVisual}
        </View>
        <View style={styles.workspaceContentColumn}>
          <View style={styles.workspaceTitleRow}>
            {titleEditor ? (
              <View style={styles.workspaceTitleEditorSlot}>{titleEditor}</View>
            ) : (
              <Text
                style={titleStyle}
                numberOfLines={isTouch ? TOUCH_TITLE_LINES : 1}
                testID={`sidebar-workspace-title-${workspace.workspaceKey}`}
              >
                {workspaceLabel}
              </Text>
            )}
            <LastOpenTag show={lastOpen} editing={titleEditor !== null} />
            <WorkspaceTitleTrailing
              workspaceKey={workspace.workspaceKey}
              waitingOn={workspace.waitingOn}
              heartbeatCount={workspace.heartbeatCount}
              serverId={workspace.serverId}
              hiddenAgentId={isHiddenFromAgents ? (threadAgentId ?? null) : null}
            >
              <WorkspaceArchiveSaveBadge
                status={workspace.archiveSaveStatus ?? null}
                handoverDone={workspace.archiveHandoverDone ?? null}
                reason={workspace.archiveSaveReason ?? null}
                testID={`sidebar-workspace-archive-save-${workspace.workspaceKey}`}
              />
              {isNew ? (
                <NewAgentBadge testID={`sidebar-workspace-new-${workspace.workspaceKey}`} />
              ) : null}
              <SidebarNoteBadge
                badge={noteBadge}
                testID={`sidebar-workspace-note-badge-${workspace.workspaceKey}`}
              />
              {children}
            </WorkspaceTitleTrailing>
          </View>
          <View style={metaStyle}>
            <WorkspaceMetaRow
              asker={asker}
              currentBranch={workspace.currentBranch}
              projectName={leadingProjectName}
              hostBadge={hostBadge ?? null}
              prHint={workspace.prHint}
              serviceSummary={serviceSummary}
              nextRunAt={workspace.nextRunAt}
              waitingOn={workspace.waitingOnJob}
              steps={workspace.steps}
              paused={workspace.paused}
              onHold={workspace.onHold}
              labels={labels}
              workspace={workspace}
            />
          </View>
        </View>
      </View>
      {!isSelectionMode && showShortcutBadge && shortcutNumber !== null ? (
        <View style={styles.shortcutBadgeOverlay} pointerEvents="none">
          <SidebarWorkspaceShortcutBadge number={shortcutNumber} />
        </View>
      ) : null}
    </View>
  );
});

function LastOpenTag({ show, editing }: { show: boolean; editing: boolean }) {
  return show && !editing ? <LastOpenTagLabel /> : null;
}

function LastOpenTagLabel() {
  const { t } = useTranslation();
  return (
    <View style={styles.lastOpenTag} testID="sidebar-workspace-last-open">
      <Text style={styles.lastOpenTagText} numberOfLines={1}>
        {t("sidebar.projectStrip.lastOpen")}
      </Text>
    </View>
  );
}

/** How the row's state weighs its title, leading visual and meta line. */
function useRowTextStyles({
  isHovered,
  isBulkSelected,
  isCreating,
  isNew,
  isArchived,
  isHiddenFromAgents,
  backdrop,
  isArchiving,
}: {
  isHovered: boolean;
  isBulkSelected: boolean;
  isCreating: boolean;
  isNew: boolean;
  isArchived: boolean;
  isHiddenFromAgents: boolean;
  backdrop: SidebarSurfaceBackdrop;
  isArchiving: boolean;
}) {
  const highlighted = isHovered || isBulkSelected;
  // A hidden chat recedes at rest the way an archived row does; hover and selection bring it
  // forward, so the open one still reads as selected.
  const atRest = archivedRowRecedes(backdrop);
  const receded = (isArchived || isHiddenFromAgents) && atRest;
  const hiddenAtRest = isHiddenFromAgents && atRest;
  return useMemo(
    () => ({
      titleStyle: [
        styles.workspaceBranchText,
        highlighted && styles.workspaceBranchTextHovered,
        isCreating && styles.workspaceBranchTextCreating,
        isNew && styles.workspaceBranchTextNew,
        receded && archivedMarkStyles.receded,
        isArchiving && styles.workspaceBranchTextArchiving,
      ],
      leadingStyle: [
        styles.leadingVisualWrapper,
        hiddenAtRest && archivedMarkStyles.receded,
        isArchiving && styles.archivingDimmed,
      ],
      metaStyle: [receded && archivedMarkStyles.receded, isArchiving && styles.archivingDimmed],
    }),
    [highlighted, isCreating, isNew, receded, hiddenAtRest, isArchiving],
  );
}

/**
 * The right end of the title line: the waiting count, the heartbeat count, then the slot for the
 * time or diff.
 */
function WorkspaceTitleTrailing({
  workspaceKey,
  waitingOn,
  heartbeatCount,
  serverId,
  hiddenAgentId,
  children,
}: {
  workspaceKey: string;
  waitingOn: number;
  heartbeatCount: number;
  serverId: string;
  /** The row's chat when it is hidden from agents: it gets the crossed-out eye. */
  hiddenAgentId: string | null;
  children?: ReactNode;
}) {
  const { waitingCount: showWaitingCount, heartbeats: showHeartbeats } = useSidebarRowItems();
  return (
    <View style={styles.workspaceTitleTrailing}>
      {hiddenAgentId ? (
        <View style={styles.titleLineBadge}>
          <HiddenFromAgentsMark
            serverId={serverId}
            agentId={hiddenAgentId}
            variant="icon"
            testID={`sidebar-workspace-hidden-${workspaceKey}`}
          />
        </View>
      ) : null}
      {showWaitingCount && waitingOn > 0 ? (
        <View style={styles.titleLineBadge}>
          <WorkspaceWaitingCount
            count={waitingOn}
            testID={`sidebar-workspace-waiting-count-${workspaceKey}`}
          />
        </View>
      ) : null}
      {showHeartbeats && heartbeatCount > 0 ? (
        <View style={styles.titleLineBadge}>
          <WorkspaceHeartbeatCount
            count={heartbeatCount}
            testID={`sidebar-workspace-heartbeat-count-${workspaceKey}`}
          />
        </View>
      ) : null}
      <View style={sidebarWorkspaceRowStyles.rowRight}>{children}</View>
    </View>
  );
}

function WorkspaceSelectionCheckbox({
  checked,
  workspaceKey,
}: {
  checked: boolean;
  workspaceKey: string;
}) {
  return (
    <View style={styles.workspaceStatusDot} testID={`sidebar-workspace-checkbox-${workspaceKey}`}>
      <View style={checked ? styles.selectionCheckboxChecked : styles.selectionCheckbox}>
        {checked ? <ThemedCheck size={11} strokeWidth={2.5} uniProps={checkedIconMapping} /> : null}
      </View>
    </View>
  );
}

function WorkspaceStatusIndicator({
  bucket,
  commandsOnly = false,
  workspaceKind,
  loading = false,
  waiting = false,
  reserveIdleSpace = true,
  hasUnsentDraft,
}: {
  bucket: SidebarWorkspaceEntry["statusBucket"];
  /** It waits on you only for commands: the command glyph and colour, not the question ones. */
  commandsOnly?: boolean;
  workspaceKind: SidebarWorkspaceEntry["workspaceKind"];
  loading?: boolean;
  /** The working chat is blocked on a background job: an hourglass, not the moving ring. */
  waiting?: boolean;
  reserveIdleSpace?: boolean;
  hasUnsentDraft: boolean;
}) {
  // Busy is the only status that moves, and it is the ring rather than a dot for the same
  // reason it is a dot elsewhere: every status in the sidebar sits in this one slot, so busy
  // has to fill it without displacing anything. A row starting up and a row working are both
  // busy, so they share the ring and differ only in testID.
  if (loading) {
    return (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-loading">
        <StatusRing />
      </View>
    );
  }

  if (waiting && bucket === "running") {
    return (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-blocked">
        <ThemedHourglass size={STATUS_INDICATOR_ALERT_SIZE} uniProps={waitingColorMapping} />
      </View>
    );
  }
  if (shouldRenderSyncedStatusLoader({ bucket })) {
    return (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-running">
        <StatusRing />
      </View>
    );
  }

  if (bucket === "waiting") {
    return (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-waiting">
        <StatusWaitingRing />
      </View>
    );
  }

  if (bucket === "needs_input" && commandsOnly) {
    return (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-needs_command">
        <ThemedCircleChevronRight
          size={STATUS_INDICATOR_ALERT_SIZE}
          uniProps={needsCommandColorMapping}
        />
      </View>
    );
  }

  if (bucket === "needs_input") {
    return (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-needs_input">
        <ThemedCircleAlert size={STATUS_INDICATOR_ALERT_SIZE} uniProps={needsInputColorMapping} />
      </View>
    );
  }

  if (bucket === "attention") {
    return (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-attention">
        <View style={styles.standaloneStatusDot} />
      </View>
    );
  }

  if (bucket === "done") {
    // A prompt the user started here and walked away from. It takes the idle slot only:
    // a busy or alerting row already pulls the user back, and they find the draft then.
    if (hasUnsentDraft) {
      return (
        <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-draft">
          <ThemedPencilLine
            size={STATUS_INDICATOR_ALERT_SIZE}
            uniProps={foregroundMutedColorMapping}
          />
        </View>
      );
    }
    // An idle row still gets a dot rather than an empty slot. Nested rows are marked as
    // workspaces by indentation alone, and with nothing in the leading slot the rail has no
    // edge to read against — a workspace carrying its own glyph starts looking like a project
    // header. The dot is muted to half opacity so it holds the rail without reporting status.
    return reserveIdleSpace ? (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-done">
        <View style={styles.idleStatusDot} />
      </View>
    ) : null;
  }

  let KindIcon: typeof Monitor;
  if (workspaceKind === "local_checkout") KindIcon = Monitor;
  else if (workspaceKind === "worktree") KindIcon = FolderGit2;
  else KindIcon = Folder;

  const dotColorStyle = getStatusDotColorStyle(bucket);
  return (
    <View style={styles.workspaceStatusDot} testID={`workspace-status-indicator-${bucket}`}>
      <DensityIcon icon={KindIcon} size="sm" color="foregroundMuted" />
      {dotColorStyle ? <StatusDotOverlay dotColorStyle={dotColorStyle} /> : null}
    </View>
  );
}

function StatusDotOverlay({ dotColorStyle }: { dotColorStyle: ViewStyle }) {
  const sidebarBackdrop = useSidebarSurfaceBackdrops().base;
  return <View style={[styles.statusDotOverlay(sidebarBackdrop), dotColorStyle]} />;
}

// A new main agent nobody has opened yet. Always visible (no hover), so phones see it too;
// it leaves once the agent is opened or the workspace is marked read.
function NewAgentBadge({ testID }: { testID: string }) {
  const { t } = useTranslation();
  const isTouch = useRevealsWithoutHover();
  const dot = useMemo(() => <View style={styles.newAgentDot} />, []);
  // The word takes about 35pt from the name, which is what a finger-width row is short of.
  if (isTouch) {
    return (
      <View
        testID={testID}
        style={styles.titleLineBadge}
        role="img"
        aria-label={t("sidebar.workspace.newAgent")}
      >
        {dot}
      </View>
    );
  }
  return (
    <View testID={testID}>
      <StatusBadge size="xs" label={t("sidebar.workspace.newAgent")} leading={dot} />
    </View>
  );
}

function getStatusDotColorStyle(bucket: StatusDotBucket) {
  switch (bucket) {
    case "needs_input":
      return styles.statusDotNeedsInput;
    case "needs_command":
      return styles.statusDotNeedsCommand;
    case "failed":
      return styles.statusDotFailed;
    case "running":
      return styles.statusDotRunning;
    case "waiting":
      return styles.statusDotWaiting;
    case "attention":
      return styles.statusDotAttention;
    case "done":
      return null;
  }
}

export const sidebarWorkspaceRowStyles = StyleSheet.create((theme) => {
  const metrics = sidebarMetrics(theme.fontSize.base);
  return {
    // A subagent workspace row under its parent row: `level` steps of the same indent, so each
    // level of nesting is its own rail and a child's status dot lines up under its parent's title.
    rowNested: (level: number) => ({
      paddingLeft: theme.spacing[2] + level * (theme.spacing[2] + theme.spacing[2]),
    }),
    rowRight: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: theme.spacing[2],
      flexShrink: 0,
    },
    shortcutBadge: {
      minWidth: 18,
      height: 18,
      paddingHorizontal: theme.spacing[1],
      alignItems: "center",
      justifyContent: "center",
      borderRadius: theme.borderRadius.sm,
      borderWidth: 1,
      borderColor: theme.colors.surface2,
      backgroundColor: theme.colors.surface0,
      flexShrink: 0,
    },
    shortcutBadgeText: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
      fontWeight: theme.fontWeight.medium,
      lineHeight: textLine(theme, 14),
    },
    hidden: { opacity: 0 },
    // The time or diff ends on the rail's visible edge, past the slot's; the kebab overlay keeps the
    // slot's edge and its scrim reaches the text's.
    trailingText: { marginRight: TRAILING_TEXT_END_MARGIN },
    // Stays position:relative at zero width so the absolutely-positioned kebab keeps
    // anchoring to the same right edge whether or not the slot holds anything.
    trailingActionSlot: {
      position: "relative",
      minHeight: metrics.titleLine,
      flexShrink: 0,
      alignItems: "flex-end",
      justifyContent: metrics.scale === 1 ? "flex-start" : "center",
    },
    trailingActionSlotReserved: { minWidth: 18 },
    // Touch shows the kebab permanently and keeps every other action in its menu, so the title
    // gets the rest of the line.
    trailingActionSlotReservedForActions: { minWidth: KEBAB_TOUCH_SLOT_WIDTH },
    trailingActionOverlay: {
      position: "absolute",
      top: 0,
      right: 0,
      flexDirection: "row",
      height: metrics.titleLine,
      alignItems: "center",
      gap: COPY_AGENT_ID_BUTTON_GAP,
    },
  };
});

export function SidebarWorkspaceShortcutBadge({ number }: { number: number }) {
  return (
    <View style={sidebarWorkspaceRowStyles.shortcutBadge}>
      <Text style={sidebarWorkspaceRowStyles.shortcutBadgeText}>{number}</Text>
    </View>
  );
}

export type SidebarWorkspaceTrailingPresentation = "visible" | "hidden" | "absent";

/** What the trailing slot holds width for: nothing, its trailing content, or the touch actions. */
export type SidebarWorkspaceTrailingSlotReservation = "none" | "content" | "actions";

/**
 * What the trailing slot shows for a row. Derived in one place because three row renderers
 * share it: the two project-mode rows and the status-mode row. The rule used to be copied
 * into each of them and immediately drifted — one call site kept hiding the diff after the
 * others stopped.
 *
 * The trailing content survives the kebab on hover and fades under the scrim instead of
 * blinking out. Touch has no hover, so its permanent kebab still hides the content outright
 * rather than scrimming an unhovered row whose background doesn't match the gradient.
 */
// oxlint-disable-next-line complexity
export function resolveTrailingActionVisibility({
  workspace,
  trailing,
  hasArchiveAction,
  isHovered,
  isTouchPlatform,
  showShortcut,
  isSelectionMode = false,
  showArchiveIndicator = false,
  isSeeThrough = false,
}: {
  workspace: SidebarWorkspaceEntry;
  trailing: SidebarWorkspaceTrailing;
  hasArchiveAction: boolean;
  isHovered: boolean;
  isTouchPlatform: boolean;
  showShortcut: boolean;
  isSelectionMode?: boolean;
  showArchiveIndicator?: boolean;
  /** Background art shows through the row, so a scrim would draw nothing over the title. */
  isSeeThrough?: boolean;
}): {
  trailingPresentation: SidebarWorkspaceTrailingPresentation;
  showKebab: boolean;
  showArchiveButton: boolean;
  showArchivingSpinner: boolean;
  showScrim: boolean;
  renderSlot: boolean;
  reserveSlotWidth: SidebarWorkspaceTrailingSlotReservation;
} {
  const hasTrailing = hasSidebarWorkspaceTrailing({ workspace, trailing });
  const allowRowActions = hasArchiveAction && !isSelectionMode;
  // Touch permanently replaces the stats with the menu. Only temporary shortcut hints and the
  // archiving spinner conceal content while retaining its width, so desktop rows do not shift.
  const hasContent = hasTrailing && !(allowRowActions && isTouchPlatform);
  // The slot only holds width for something that permanently sits in it. Trailing content
  // does; the archive button and kebab only do on touch, where there is no hover for them to
  // appear on and so no scrim to let them overlay the title. Everywhere else the width goes
  // back to the title and the actions fade in over its tail. Kept across archiving so the
  // title column never changes width.
  let reserveSlotWidth: SidebarWorkspaceTrailingSlotReservation = "none";
  if (hasContent) reserveSlotWidth = "content";
  if (allowRowActions && isTouchPlatform) reserveSlotWidth = "actions";

  if (showArchiveIndicator) {
    const needsScrim = !hasContent && !isTouchPlatform;
    return {
      trailingPresentation: hasContent ? "hidden" : "absent",
      showKebab: false,
      showArchiveButton: false,
      showArchivingSpinner: true,
      // On a pointer row without trailing content, scrim the title tail behind the spinner
      // using the row's current backdrop so the title never reflows. With art showing through the
      // row there is nothing to scrim with, and the title ends before the spinner.
      showScrim: needsScrim && !isSeeThrough,
      renderSlot: true,
      reserveSlotWidth: needsScrim && isSeeThrough ? "actions" : reserveSlotWidth,
    };
  }

  const showKebab = Boolean(allowRowActions && (isHovered || isTouchPlatform)) && !showShortcut;
  let trailingPresentation: SidebarWorkspaceTrailingPresentation = "absent";
  if (hasContent) trailingPresentation = showShortcut ? "hidden" : "visible";
  return {
    trailingPresentation,
    showKebab,
    // One-click archive is a pointer affordance: on touch it would sit a few pixels from the
    // kebab and turn a miss into an archive.
    showArchiveButton: showKebab && isHovered && !isTouchPlatform,
    showArchivingSpinner: false,
    // The scrim paints the row's own hover background, so it can only be drawn on a hovered
    // row — over an unhovered one the gradient fades to the wrong color. That is also why
    // touch, which shows the kebab without ever hovering, never gets one.
    showScrim: showKebab && isHovered,
    renderSlot: allowRowActions || hasTrailing,
    reserveSlotWidth,
  };
}

export function SidebarWorkspaceTrailingActionSlot({
  reserveWidth,
  children,
}: {
  reserveWidth: SidebarWorkspaceTrailingSlotReservation;
  children: ReactNode;
}) {
  return (
    <View
      style={[
        sidebarWorkspaceRowStyles.trailingActionSlot,
        reserveWidth === "content" && sidebarWorkspaceRowStyles.trailingActionSlotReserved,
        reserveWidth === "actions" &&
          sidebarWorkspaceRowStyles.trailingActionSlotReservedForActions,
      ]}
    >
      {children}
    </View>
  );
}

export function SidebarWorkspaceTrailingActionBase({
  presentation,
  children,
}: {
  presentation: SidebarWorkspaceTrailingPresentation;
  children: ReactNode;
}) {
  if (presentation === "absent") return null;
  return (
    <View
      style={[
        sidebarWorkspaceRowStyles.trailingText,
        presentation === "hidden" && sidebarWorkspaceRowStyles.hidden,
      ]}
    >
      {children}
    </View>
  );
}

export function SidebarWorkspaceTrailingActionOverlay({
  visible,
  scrimBackdrop,
  workspaceKey,
  serverId,
  workspaceId,
  onArchiveButtonPress,
  showArchiveIndicator = false,
  indicatorLabel,
  children,
}: {
  visible: boolean;
  /** Fade the row into the actions when something (the diff stat) is still rendered behind it. */
  scrimBackdrop?: SidebarSurfaceBackdrop;
  workspaceKey: string;
  /**
   * With both set, shows the copy-agent-id button first, ahead of the archive button. Not on the
   * compact layout: there the row's ⋮ menu carries Copy agent ID, which keeps phone rows light.
   */
  serverId?: string;
  workspaceId?: string;
  /**
   * Shows the archive button left of the kebab. It overlays the title like the kebab does, so
   * the scrim widens to cover it rather than the slot reserving its width.
   */
  onArchiveButtonPress?: () => void;
  /** Replaces hover actions with a neutral spinner in the same trailing slot. */
  showArchiveIndicator?: boolean;
  /** What the spinner stands for, when it is not archiving. */
  indicatorLabel?: string;
  children: ReactNode;
}) {
  const isTouch = useRevealsWithoutHover();
  const { t } = useTranslation();
  if (showArchiveIndicator) {
    return (
      <>
        {scrimBackdrop ? (
          <TrailingActionScrim
            backdrop={scrimBackdrop}
            width={SCRIM_WIDTH}
            overhang={TRAILING_TEXT_OVERHANG}
            testID="sidebar-workspace-trailing-scrim"
          />
        ) : null}
        <View
          style={sidebarWorkspaceRowStyles.trailingActionOverlay}
          testID="workspace-archive-pending-indicator"
        >
          <View style={styles.archivingSpinnerSlot}>
            <ThemedLoadingSpinner
              size={14}
              uniProps={foregroundMutedColorMapping}
              accessibilityLabel={indicatorLabel ?? t("sidebar.workspace.actions.archiving")}
            />
          </View>
        </View>
      </>
    );
  }
  if (!visible || !children) return null;
  const showCopyAgentId = serverId !== undefined && workspaceId !== undefined && !isTouch;
  return (
    <>
      {scrimBackdrop ? (
        <TrailingActionScrim
          backdrop={scrimBackdrop}
          width={
            SCRIM_WIDTH +
            (showCopyAgentId ? COPY_AGENT_ID_BUTTON_FOOTPRINT : 0) +
            (onArchiveButtonPress ? ARCHIVE_BUTTON_FOOTPRINT : 0)
          }
          overhang={TRAILING_TEXT_OVERHANG}
          testID="sidebar-workspace-trailing-scrim"
        />
      ) : null}
      <View style={sidebarWorkspaceRowStyles.trailingActionOverlay}>
        {showCopyAgentId ? (
          <SidebarWorkspaceCopyAgentIdButton
            workspaceKey={workspaceKey}
            serverId={serverId}
            workspaceId={workspaceId}
          />
        ) : null}
        {onArchiveButtonPress ? (
          <SidebarWorkspaceArchiveButton
            workspaceKey={workspaceKey}
            onArchive={onArchiveButtonPress}
          />
        ) : null}
        {children}
      </View>
    </>
  );
}

/** A touch screen has no hover card to read a cut name in, so the row shows more of it. */
const TOUCH_TITLE_LINES = 2;

// The status dot centres on the title's first line, so both share its line height.
const styles = StyleSheet.create((theme) => {
  const metrics = sidebarMetrics(theme.fontSize.base);
  return {
    workspaceRowContent: {
      position: "relative",
    },
    workspaceRowMain: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: theme.spacing[2],
      width: "100%",
    },
    leadingVisualWrapper: {
      flexShrink: 0,
    },
    archivingDimmed: {
      opacity: 0.55,
    },
    archivingSpinnerSlot: {
      width: 18,
      height: metrics.titleLine,
      alignItems: "center",
      justifyContent: "center",
    },
    workspaceContentColumn: {
      flex: 1,
      minWidth: 0,
    },
    workspaceTitleRow: {
      flexDirection: "row",
      alignItems: "flex-start",
      justifyContent: "space-between",
      gap: theme.spacing[2],
    },
    lastOpenTag: {
      flexShrink: 0,
      marginTop: 1,
      paddingHorizontal: theme.spacing[1],
      borderRadius: theme.borderRadius.sm,
      borderWidth: 1,
      borderColor: theme.colors.accent,
    },
    lastOpenTagText: {
      color: theme.colors.accent,
      fontSize: theme.fontSize.sm,
      fontWeight: theme.fontWeight.medium,
      lineHeight: metrics.metaLine,
    },
    // The waiting count and the slot for the time or diff, as far apart as items on the meta line.
    workspaceTitleTrailing: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: theme.spacing[1.5],
      flexShrink: 0,
    },
    // A row badge on the title line: centred on the line, so it never changes the row's height.
    titleLineBadge: {
      height: metrics.titleLine,
      justifyContent: "center",
    },
    shortcutBadgeOverlay: {
      position: "absolute",
      top: 1,
      right: 0,
    },
    workspaceStatusDot: {
      position: "relative",
      width: densityIconBox("md"),
      height: metrics.titleLine,
      borderRadius: theme.borderRadius.full,
      flexShrink: 0,
      alignItems: "center",
      justifyContent: "center",
    },
    selectionCheckbox: {
      width: bySizing({ touch: 18, pointer: 15 }),
      height: bySizing({ touch: 18, pointer: 15 }),
      borderRadius: theme.borderRadius.sm,
      borderWidth: 1.5,
      borderColor: theme.colors.borderAccent,
      alignItems: "center",
      justifyContent: "center",
    },
    selectionCheckboxChecked: {
      width: bySizing({ touch: 18, pointer: 15 }),
      height: bySizing({ touch: 18, pointer: 15 }),
      borderRadius: theme.borderRadius.sm,
      borderWidth: 1.5,
      borderColor: theme.colors.accent,
      backgroundColor: theme.colors.accent,
      alignItems: "center",
      justifyContent: "center",
    },
    statusDotOverlay: (sidebar: SidebarSurfaceBackdrop) => ({
      position: "absolute",
      right: 0,
      bottom: 0,
      borderRadius: theme.borderRadius.full,
      ...knockoutRing(theme.colors[sidebar], { size: STATUS_INDICATOR_DOT_SIZE, width: 1 }),
    }),
    standaloneStatusDot: {
      width: STATUS_INDICATOR_FILLED_DOT_SIZE,
      height: STATUS_INDICATOR_FILLED_DOT_SIZE,
      borderRadius: theme.borderRadius.full,
      backgroundColor: getStatusDotColor({ theme, bucket: "attention" }) ?? undefined,
    },
    idleStatusDot: {
      width: STATUS_INDICATOR_FILLED_DOT_SIZE,
      height: STATUS_INDICATOR_FILLED_DOT_SIZE,
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.foregroundExtraMuted,
      opacity: 0.3,
    },
    // The title owns the first line outright now that the host, change request and CI moved
    // to the meta row, so it takes the full width the trailing slot leaves behind.
    workspaceBranchText: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.base,
      fontWeight: "400",
      lineHeight: metrics.titleLine,
      opacity: 0.76,
      flex: 1,
      minWidth: 0,
    },
    workspaceTitleEditorSlot: {
      height: metrics.titleLine,
      flex: 1,
      minWidth: 0,
    },
    workspaceBranchTextCreating: {
      opacity: 0.92,
    },
    workspaceBranchTextHovered: {
      opacity: 1,
    },
    workspaceBranchTextNew: {
      fontWeight: theme.fontWeight.semibold,
      opacity: 1,
    },
    newAgentDot: {
      width: STATUS_INDICATOR_FILLED_DOT_SIZE,
      height: STATUS_INDICATOR_FILLED_DOT_SIZE,
      borderRadius: theme.borderRadius.full,
      // The New main chat row of Dot colours (purple by default), not the green accent.
      backgroundColor: theme.colors.statusDotNewChat,
    },
    workspaceBranchTextArchiving: {
      opacity: 0.45,
    },
    statusDotNeedsInput: {
      backgroundColor: getStatusDotColor({ theme, bucket: "needs_input" }) ?? undefined,
    },
    statusDotNeedsCommand: {
      backgroundColor: getStatusDotColor({ theme, bucket: "needs_command" }) ?? undefined,
    },
    statusDotFailed: {
      backgroundColor: getStatusDotColor({ theme, bucket: "failed" }) ?? undefined,
    },
    statusDotRunning: {
      backgroundColor: getStatusDotColor({ theme, bucket: "running" }) ?? undefined,
    },
    statusDotWaiting: {
      backgroundColor: getStatusDotColor({ theme, bucket: "waiting" }) ?? undefined,
    },
    statusDotAttention: {
      backgroundColor: getStatusDotColor({ theme, bucket: "attention" }) ?? undefined,
    },
  };
});
