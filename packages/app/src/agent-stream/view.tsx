import { ChatFind, ChatFindExpansion } from "@/agent-stream/chat-find";
import type { ChatFindProps } from "@/agent-stream/chat-find/types";
import { permissionActionTestId, usePermissionAnswer } from "@/agent-stream/permission-answer";
import { PermissionAnswerNotice } from "@/agent-stream/permission-answer-notice";
import { WaitingPermissionBox } from "@/waiting-focus/permission-box";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useRetainedValue } from "@/hooks/use-retained-value";
import React, {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  View,
  Text,
  Pressable,
  Platform,
  type PressableStateCallbackType,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { textLine } from "@/styles/text-line";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import X from "lucide-react-native/icons/x";
import {
  AssistantMessage,
  SpeakMessage,
  UserMessage,
  Notification,
  ToolCall,
  TodoListCard,
  ProviderSwitchMarker,
  MessageOuterSpacingProvider,
  type InlinePathTarget,
} from "@/components/message";
import { PlanCard } from "@/components/plan-card";
import { getStreamItemMessageId, type StreamItem } from "@/types/stream";
import { readTurnFailure } from "@/types/turn-failure";
import type { PendingMessageSubmission } from "@/composer/submission/model";
import type { TurnPresentation } from "@/timeline/turn-liveness";
import type { PendingPermission } from "@/types/shared";
import type { AgentCapabilityFlags, AgentPermissionAction } from "@getpaseo/protocol/agent-types";
import type { AgentScreenAgent } from "@/hooks/use-agent-screen-state-machine";
import { useSessionStore, useSessionStreamStore } from "@/stores/session-store";
import { useRevealedText } from "@/hooks/use-revealed-text";
import { buildAbsoluteExplorerPath } from "@/utils/explorer-paths";
import type { WorkspaceRef } from "@/workspace/ref";
import { useLoadOlderAgentHistory } from "@/hooks/use-load-older-agent-history";
import { resolveContentMaxWidth, useSettings } from "@/hooks/use-settings";
import type { ToastApi } from "@/components/toast-host";
import { isPromptInActiveSegment } from "@/components/rewind/use-rewind-capabilities";
import { returnToTimelineTail } from "./timeline-tail-navigation";
import { ToolCallDetailsContent } from "@/components/tool-call-details";
import { QuestionFormCard } from "@/components/question-form-card";
import {
  ToolCallExpansionContext,
  useAgentToolCallExpansion,
  useExpandedToolCallGroups,
} from "@/tool-calls/expansion-context";
import {
  UserMessageExpansionContext,
  useAgentUserMessageExpansion,
} from "@/components/user-message/expansion-context";
import { ToolCallSheetProvider } from "@/components/tool-call-sheet";
import { useLiveHead, useLiveHeadRows } from "./live-head";
import { createStreamPresentation } from "./presentation";
import { useUserAttribution } from "./use-user-attribution";
import { isGroupableToolCall } from "@/tool-calls/detail-level/grouping";
import { ChatWorksScope } from "@/tool-calls/running-context";
import {
  TOOL_CALL_RUN_DETAIL_MAX_HEIGHT,
  ToolCallRunRow,
} from "@/tool-calls/detail-level/overview/view";
import { IndentRail } from "@/components/indent-rail";
import {
  createTurnDisclosure,
  getUnfoldedCallIds,
  returnToEnd,
  setTurnExpanded,
  syncLiveTurn,
} from "./turn-collapse/disclosure";
import type { LiveTurnInfo } from "./turn-collapse/model";
import { TurnSummaryLine } from "./turn-collapse/summary-line";
import { TurnFailureRow } from "./turn-failure/row";
import { CompactionLine } from "./compaction/line";
import {
  endsInCompactionLine,
  isCompacting,
  isShownByCompactionLine,
  selectCompactingAgent,
} from "./compaction/model";
import { type AgentStreamRenderModel, buildAgentStreamRenderModel } from "./model";
import { resolveStreamRenderStrategy } from "./strategy-resolver";
import { getInitialEndPinMode } from "./native-end-pin";
import { type StreamSegmentRenderers, type StreamViewportHandle } from "./strategy";
import { renderStreamRow, type RenderStreamItem } from "./stream-row";
import { type NearBottom, useIsNearBottom, useNearBottom } from "./near-bottom";
import { createScrollMoves } from "./scroll-moves";
import { useNewMessageCount } from "./new-messages";
import { ChatOutline } from "@/agent-stream/chat-outline/outline";
import { useChatOutline } from "@/agent-stream/chat-outline/use-chat-outline";
import { CHAT_COLUMN_RAIL_DATASET, useChatOutlineRail } from "@/chat-rail";
import {
  getHostRuntimeStore,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { planTimelineTailFetch } from "@/timeline/timeline-sync-plan";
import {
  CompletedTurnFooterRow,
  TurnFooter,
  TURN_FOOTER_BOTTOM_SPACING,
  type AssistantTurnForkHandler,
  type InFlightTurnForkHandler,
  type TurnContentStrategy,
} from "./turn-footer";
import { resolveBottomOverlayTailInset } from "./bottom-overlay-inset";
import { layoutStream, type StreamLayoutItem } from "./layout";
import {
  type BottomAnchorLocalRequest,
  type BottomAnchorRouteRequest,
} from "./bottom-anchor-controller";
import { createAssistantImageOccurrenceKey } from "@/assistant-image/acquisition-cache";
import { MarkdownOccurrenceContext } from "@/components/markdown/occurrence-context";
import { AssistantSelectionCopySurface } from "@/assistant-selection-copy/surface";
import { ChatNoteRowProvider, ChatNotesProvider } from "@/chat-notes/context";
import { ChatNotesSurface } from "@/chat-notes/surface";
import { AssistantFileLinkResolverProvider, createInlinePathOpener } from "@/assistant-file-links";
import { pickFileHostForChat } from "@/assistant-file-links/host-pick-runtime";
import { resolveFileLinkSearchRoots } from "@/assistant-file-links/ladder";
import { createToolCallPathIndex } from "@/assistant-file-links/tool-call-paths";
import { resolveWorkspaceMapKeyByIdentity } from "@/utils/workspace-identity";
import { useOfflineAutoSave } from "@/offline-files/use-auto-save";
import { CodeRunScopeProvider } from "@/code-run/scope";
import { useOpenOutsideWorkspaceFolder } from "@/workspace/open-in-file-manager/outside-folder";
import {
  createWorkspaceFileTabTarget,
  type WorkspaceFileLocation,
  type OpenFileDisposition,
  type WorkspaceFileOpenRequest,
} from "@/workspace/file-open";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { revealChatDrawerTerminal } from "@/terminal-drawer/reveal";
import { useReadingPlace } from "@/agent-stream/reading-place/use-reading-place";
import { useMarkdownParserReady } from "@/components/markdown/parser-ready";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useForkAgent } from "@/hooks/use-fork-agent";
import { isWeb } from "@/constants/platform";
import type { Theme } from "@/styles/theme";
import { recordRenderProfileReasons } from "@/utils/render-profiler";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { isLoadedHistoryWithinAutoLoadBudget } from "./history-start-pagination";
import { useStreamHistoryWindow } from "./use-stream-history-window";
import { PluginMarkdownSurface } from "@/plugins/markdown-surface";
import {
  PluginTimelineItemView,
  useInstalledTimelineTransform,
  useIsReplyTransformed,
} from "@/plugins/timeline";
import { useElsewhereQuestionMarks } from "@/questions/elsewhere-line";
import { ChatQuestionsProvider, useHeldQuestionLabels } from "@/questions/held-line";
import { MarkUpChatProvider } from "@/markup/chat-context";
import { findQuestionMessageId } from "@/questions/question-lines";
import { jumpToQuestionMessage } from "@/questions/jump";
import { PluginChatFooterItems, useInsidePluginChatFooter } from "@/plugins/chat-footer-items";
import { useInstalledPlugins } from "@/plugins/registry";

function renderLiveAuxiliaryNode(input: {
  pendingPermissions: ReactNode;
  turnFooter: ReactNode;
}): ReactNode {
  if (!input.pendingPermissions && !input.turnFooter) {
    return null;
  }
  return (
    <>
      {input.turnFooter}
      {input.pendingPermissions ? (
        <View style={stylesheet.contentWrapper}>
          <View style={stylesheet.listHeaderContent}>{input.pendingPermissions}</View>
        </View>
      ) : null}
    </>
  );
}

function renderPendingPermissionsNode(input: {
  pendingPermissions: PendingPermission[];
  serverId: string;
}): ReactNode {
  if (input.pendingPermissions.length === 0) {
    return null;
  }
  return (
    <View style={stylesheet.permissionsContainer}>
      {input.pendingPermissions.map((permission, index) => (
        <WaitingPermissionBox
          key={permission.key}
          serverId={input.serverId}
          agentId={permission.agentId}
          isNext={index === 0}
        >
          <PermissionRequestCard permission={permission} serverId={input.serverId} />
        </WaitingPermissionBox>
      ))}
    </View>
  );
}

/**
 * Where a row sits in an opened turn: its summary line's row, a row inside the turn, or the
 * turn's last row. The rail runs through the gaps between them so the turn reads as one block.
 */
type TurnIndent = "none" | "openedHost" | "nested" | "lastNested";

function renderStreamItemWithTurnFooter(input: {
  content: ReactNode;
  layoutItem: StreamLayoutItem;
  turnIndent: TurnIndent;
  strategy: TurnContentStrategy;
  supportsTimelineCursor: boolean;
  onForkAssistantTurn?: AssistantTurnForkHandler;
}): ReactNode {
  if (!input.content) {
    return null;
  }

  const footerHost = input.layoutItem.completedFooter;
  const footer = footerHost ? (
    <CompletedTurnFooterRow
      strategy={input.strategy}
      items={footerHost.items}
      timing={footerHost.timing}
      startIndex={footerHost.startIndex}
      turnMetrics={footerHost.turnMetrics}
      nextTurnCursor={input.layoutItem.belowItem?.timelineCursor}
      supportsTimelineCursor={input.supportsTimelineCursor}
      onForkAssistantTurn={input.onForkAssistantTurn}
    />
  ) : null;
  const content = (
    <StreamItemWrapper gapBelow={input.layoutItem.gapBelow} turnIndent={input.turnIndent}>
      {input.content}
    </StreamItemWrapper>
  );

  if (input.layoutItem.frameOrder === "footer-then-content") {
    return (
      <>
        {footer}
        {content}
      </>
    );
  }

  return (
    <>
      {content}
      {footer}
    </>
  );
}

function renderListEmptyComponent(input: {
  renderModel: AgentStreamRenderModel;
  emptyStateStyle: StyleProp<ViewStyle>;
  emptyText: string;
}): ReactNode {
  if (
    input.renderModel.boundary.hasVirtualizedHistory ||
    input.renderModel.boundary.hasMountedHistory ||
    input.renderModel.boundary.hasLiveHead ||
    input.renderModel.auxiliary.pendingPermissions ||
    input.renderModel.auxiliary.turnFooter
  ) {
    return null;
  }

  return (
    <View style={input.emptyStateStyle}>
      <Text style={stylesheet.emptyStateText}>{input.emptyText}</Text>
    </View>
  );
}

export interface AgentStreamViewHandle {
  scrollToBottom(reason?: BottomAnchorLocalRequest["reason"]): void;
  scrollByPage(direction: 1 | -1): void;
  prepareForViewportChange(): void;
}

/**
 * True when the active stream viewport synchronously pins cached history to the end before Frame 1
 * paints, so the host pane can render cached history visible on Commit 1 without a loading cover.
 */
export function hasSynchronousInitialStreamPlacement(): boolean {
  return !isWeb && getInitialEndPinMode() === "synchronous";
}

export interface AgentStreamViewProps {
  agentId: string;
  serverId?: string;
  workspace?: WorkspaceRef;
  context: AgentScreenAgent;
  streamItems: StreamItem[];
  streamHead?: StreamItem[];
  pendingPermissions: Map<string, PendingPermission>;
  pendingMessageSubmissions?: readonly PendingMessageSubmission[];
  turnPresentation: TurnPresentation;
  routeBottomAnchorRequest?: BottomAnchorRouteRequest | null;
  isAuthoritativeHistoryReady?: boolean;
  isInitialHistoryLoading?: boolean;
  revealInitialHistory?: boolean;
  suppressInitialHide?: boolean;
  /** When supplied, the host pane owns the full-pane initial-fill loading overlay. */
  onInitialHistoryVisibilityChange?: (visible: boolean) => void;
  /** Tail space required by a transparent overlay rendered at the bottom edge. */
  bottomOverlayTailClearance?: number;
  /** Bottom offset required for controls floating above that overlay. */
  bottomOverlayControlClearance?: number;
  toast?: ToastApi | null;
  onOpenWorkspaceFile?: (request: WorkspaceFileOpenRequest) => void;
  onOpenWorkspaceDirectory?: (directoryPath: string) => void;
  readOnly?: boolean;
  /** Said where the messages would be when there are none; a chat to start is the default. */
  emptyText?: string;
  /** The pending permissions have their keys outside the timeline, so it draws no cards for them. */
  hidesPermissionCards?: boolean;
  historyPagination?: {
    hasOlder: boolean;
    isLoadingOlder: boolean;
    progressKey: string | null;
    onLoadOlder: () => boolean | Promise<boolean>;
  };
}

const AGENT_CAPABILITY_FLAG_KEYS: (keyof AgentCapabilityFlags)[] = [
  "supportsStreaming",
  "supportsSessionPersistence",
  "supportsDynamicModes",
  "supportsMcpServers",
  "supportsReasoningStream",
  "supportsToolInvocations",
  "supportsRewindConversation",
  "supportsRewindFiles",
  "supportsRewindBoth",
  "supportsNativeFork",
];

const EMPTY_STREAM_HEAD: StreamItem[] = [];

/** The workspace the stream is mounted in, else the one its agent record names. */
function resolveStreamWorkspaceId({
  context,
  workspace,
}: Pick<AgentStreamViewProps, "context" | "workspace">) {
  return workspace?.workspaceId ?? context.workspaceId;
}

/**
 * Where the stream's code blocks are. A read-only stream is a provider subagent's transcript,
 * whose ID names no agent, so its blocks are only in the workspace.
 */
function codeBlockPlace({
  agentId,
  context,
  workspace,
  readOnly,
}: Pick<AgentStreamViewProps, "agentId" | "context" | "workspace" | "readOnly">) {
  return {
    workspaceId: resolveStreamWorkspaceId({ context, workspace }),
    agentId: readOnly ? undefined : agentId,
  };
}

const EMPTY_PENDING_MESSAGE_SUBMISSIONS: readonly PendingMessageSubmission[] = [];

function resolveBottomOverlayControlOffset(clearance: number | undefined): number {
  return Math.max(16, clearance ?? 0);
}

/** Read-only transcripts (provider subagent threads) show commands without running them. */
function resolveCodeRunWorkspaceId(input: {
  readOnly: boolean;
  workspaceId: string | null | undefined;
}): string | null {
  if (input.readOnly || !input.workspaceId) return null;
  return input.workspaceId;
}

/**
 * Owns the reader's turn disclosure; `turn-collapse/disclosure.ts` holds the rules. A turn that
 * ends while the reader is away from the end folds once they are back at it.
 */
function useTurnCollapseControl(input: {
  agentId: string;
  toolCallExpansion: ReturnType<typeof useAgentToolCallExpansion>;
}) {
  const { agentId, toolCallExpansion } = input;
  const followingEnd = useNearBottom(agentId);
  const [disclosure, setDisclosure] = useState(() => createTurnDisclosure(agentId));

  useEffect(
    () =>
      followingEnd.subscribe(() => {
        if (!followingEnd.get()) return;
        setDisclosure((previous) => returnToEnd(previous, toolCallExpansion.hasOpenDisclosure));
      }),
    [followingEnd, toolCallExpansion],
  );

  const syncTurn = (liveTurn: LiveTurnInfo | null) => {
    const next = syncLiveTurn(disclosure, {
      agentId,
      liveTurn,
      hasOpenDisclosure: toolCallExpansion.hasOpenDisclosure,
      isFollowingEnd: followingEnd.get(),
    });
    if (next !== disclosure) setDisclosure(next);
  };

  const expandTurn = useCallback((hostId: string, expanded: boolean) => {
    setDisclosure((previous) => setTurnExpanded(previous, hostId, expanded));
  }, []);

  return {
    expandedTurnHostIds: disclosure.expandedHostIds,
    unfoldedCallIds: useMemo(() => getUnfoldedCallIds(disclosure), [disclosure]),
    followingEnd,
    syncLiveTurn: syncTurn,
    setTurnExpanded: expandTurn,
  };
}

// Keep entry/exit animations off on Android due to RN dispatchDraw crashes
// tracked in react-native-reanimated#8422.
const shouldDisableEntryExitAnimations = Platform.OS === "android";
const scrollIndicatorFadeIn = shouldDisableEntryExitAnimations ? undefined : FadeIn.duration(200);
const scrollIndicatorFadeOut = shouldDisableEntryExitAnimations ? undefined : FadeOut.duration(200);

/**
 * Jump to the latest. Wide layouts centre a large arrow over the transcript's foot. On the phone
 * that centre is the line the reader is reading, so the arrow goes small to the bottom-right
 * corner, just above the composer, and counts the replies that arrived while they read.
 */
function ScrollToBottomButton({
  nearBottom,
  isTimelineDetached,
  bottomOffset,
  onPress,
  corner,
  tail,
  head,
}: {
  nearBottom: NearBottom;
  isTimelineDetached: boolean;
  bottomOffset: number;
  onPress: () => void;
  corner: boolean;
  tail: readonly StreamItem[];
  head: readonly StreamItem[];
}) {
  const { t } = useTranslation();
  const isNearBottom = useIsNearBottom(nearBottom);
  const isShown = !isNearBottom || isTimelineDetached;
  const newCount = useNewMessageCount({ isAtEnd: !(corner && isShown), tail, head });
  const containerStyle = useMemo(
    () => [
      corner ? stylesheet.scrollToBottomCorner : stylesheet.scrollToBottomContainer,
      { bottom: bottomOffset },
    ],
    [bottomOffset, corner],
  );
  if (!isShown) return null;
  return (
    <View
      style={containerStyle}
      dataSet={corner ? undefined : CHAT_COLUMN_RAIL_DATASET}
      pointerEvents="box-none"
    >
      <Animated.View entering={scrollIndicatorFadeIn} exiting={scrollIndicatorFadeOut}>
        <Pressable
          style={corner ? stylesheet.scrollToBottomCornerButton : stylesheet.scrollToBottomButton}
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={
            newCount > 0
              ? t("agentStream.scrollToBottomNew", { count: newCount })
              : t("agentStream.scrollToBottom")
          }
          testID="scroll-to-bottom-button"
        >
          <ChevronDown size={corner ? 20 : 24} color={stylesheet.scrollToBottomIcon.color} />
          {newCount > 0 ? (
            <View style={stylesheet.scrollToBottomCount} testID="scroll-to-bottom-count">
              <Text style={stylesheet.scrollToBottomCountText}>
                {newCount > 99 ? "99+" : newCount}
              </Text>
            </View>
          ) : null}
        </Pressable>
      </Animated.View>
    </View>
  );
}

function resolveStreamServerId(
  serverId: AgentStreamViewProps["serverId"],
  context: AgentStreamViewProps["context"],
): string {
  return serverId ?? context.serverId ?? "";
}

/** The caller's own paging when it has one, or the agent's history. */
function useHistoryPagination({
  own,
  ...agent
}: Parameters<typeof useLoadOlderAgentHistory>[0] & {
  own: AgentStreamViewProps["historyPagination"];
}) {
  const agentHistory = useLoadOlderAgentHistory(agent);
  return own ? { ...own, loadOlder: own.onLoadOlder } : agentHistory;
}

function hasLeadingPartialTurnSummary(items: readonly StreamItem[]): boolean {
  const first = items[0];
  return first?.kind === "turn_summary" && first.isPartial === true;
}

function resolveOlderHistoryProgressKey(
  remoteProgressKey: string | null,
  historyWindowStart: number,
  hasLocalHistory: boolean,
): string | null {
  if (hasLocalHistory) {
    return `${remoteProgressKey ?? "local"}:${historyWindowStart}`;
  }
  if (remoteProgressKey === null) {
    return null;
  }
  return `${remoteProgressKey}:${historyWindowStart}`;
}

const AgentStreamViewComponent = forwardRef<AgentStreamViewHandle, AgentStreamViewProps>(
  function AgentStreamView(
    {
      agentId,
      serverId,
      workspace,
      context,
      streamItems,
      streamHead: providedStreamHead,
      pendingPermissions,
      pendingMessageSubmissions = EMPTY_PENDING_MESSAGE_SUBMISSIONS,
      turnPresentation,
      routeBottomAnchorRequest = null,
      isAuthoritativeHistoryReady = true,
      isInitialHistoryLoading,
      revealInitialHistory,
      suppressInitialHide,
      onInitialHistoryVisibilityChange,
      bottomOverlayTailClearance = 0,
      bottomOverlayControlClearance,
      toast,
      onOpenWorkspaceFile,
      onOpenWorkspaceDirectory,
      readOnly = false,
      emptyText,
      hidesPermissionCards,
      historyPagination,
    },
    ref,
  ) {
    const { t } = useTranslation();
    const autoExpandReasoning = useSettings((settings) => settings.autoExpandReasoning);
    const chatDisplay = useSettings((settings) => settings.chatDisplay);
    const contentMaxWidth = useSettings(resolveContentMaxWidth);
    const viewportRef = useRef<StreamViewportHandle | null>(null);
    const pendingClientMessageIds = useMemo(
      () => new Set(pendingMessageSubmissions.map((submission) => submission.clientMessageId)),
      [pendingMessageSubmissions],
    );
    const isMobile = useIsCompactFormFactor();
    const streamRenderStrategy = useMemo(
      () =>
        resolveStreamRenderStrategy({
          platform: Platform.OS,
          isMobileBreakpoint: isMobile,
        }),
      [isMobile],
    );
    const nearBottom = useNearBottom(agentId);
    const [expandedInlineToolCallIds, setExpandedInlineToolCallIds] = useState<Set<string>>(
      new Set(),
    );
    const toolCallExpansion = useAgentToolCallExpansion(agentId);
    const userMessageExpansion = useAgentUserMessageExpansion(agentId);
    const expandedToolCallGroups = useExpandedToolCallGroups(toolCallExpansion);
    // Get serverId (fallback to agent's serverId if not provided)
    const resolvedServerId = resolveStreamServerId(serverId, context);
    const transformTimelineItem = useInstalledTimelineTransform(resolvedServerId);

    const client = useSessionStore((state) => state.sessions[resolvedServerId]?.client ?? null);
    // The job the open turn is blocked on, so the footer shows an hourglass, not the loader.
    const waitingOn = useSessionStore(
      (state) =>
        state.sessions[resolvedServerId]?.agents.get(agentId)?.backgroundWork?.waitingOn?.title ??
        null,
    );
    const isAgentCompacting = useSessionStore((state) =>
      isCompacting(selectCompactingAgent(state.sessions[resolvedServerId], agentId)),
    );
    // COMPAT(compactingSince): added in v0.23.0, remove after 2027-06-24. Older hosts keep the
    // `/compact` bubble.
    const hostTracksCompaction = useSessionStore(
      (state) =>
        selectCompactingAgent(state.sessions[resolvedServerId], agentId)?.compactingSince !==
        undefined,
    );
    const isActive = useRetainedPanelActive();
    const isReplyTransformed = useIsReplyTransformed(resolvedServerId);
    const isReplyTextApart = turnPresentation.isActive && !isReplyTransformed;
    const liveHead = useLiveHead({
      serverId: resolvedServerId,
      agentId,
      shown: isActive,
      // A turn that ends shows its whole text at once, so the rows bring it.
      textApart: isReplyTextApart,
    });
    const sessionStreamHead = useLiveHeadRows(liveHead);
    const getLiveReplies = useStableEvent(() =>
      providedStreamHead || !isReplyTextApart ? undefined : liveHead,
    );
    const streamHead = providedStreamHead ?? sessionStreamHead;
    const forkAgent = useForkAgent({ serverId: resolvedServerId, toast, readOnly });
    const supportsAgentForkContextCursor = useSessionStore(
      (state) =>
        state.sessions[resolvedServerId]?.serverInfo?.features?.agentForkContextCursor === true,
    );
    const timelineEpoch = useSessionStreamStore(
      (state) => state.sessions[resolvedServerId]?.agentTimelineCursor.get(agentId)?.epoch ?? null,
    );
    const timelineRewindSeq = useSessionStore((state) => {
      const rewind = state.sessions[resolvedServerId]?.agentTimelineLatestRewind.get(agentId);
      return rewind && rewind.epoch === timelineEpoch ? rewind.seq : null;
    });
    const isTimelineDetached = useSessionStore(
      (state) => state.sessions[resolvedServerId]?.agentTimelineHasNewer.get(agentId) === true,
    );

    const workspaceId = resolveStreamWorkspaceId({ context, workspace });
    const workspaceRoot = context.cwd?.trim() || "";
    // Folders above the agent's cwd that a chat file name is searched in when the cwd misses it.
    const workspaceFolder = useSessionStore((state) => {
      const workspaces = state.sessions[resolvedServerId]?.workspaces;
      const key = resolveWorkspaceMapKeyByIdentity({
        workspaces,
        workspaceId: context.workspaceId,
      });
      return key ? workspaces?.get(key)?.workspaceDirectory : undefined;
    });
    const projectFolder = useSessionStore((state) => {
      const workspaces = state.sessions[resolvedServerId]?.workspaces;
      const key = resolveWorkspaceMapKeyByIdentity({
        workspaces,
        workspaceId: context.workspaceId,
      });
      return key ? (workspaces?.get(key)?.projectRootPath ?? undefined) : undefined;
    });
    const searchRoots = useMemo(
      () => resolveFileLinkSearchRoots({ workspaceRoot, workspaceFolder, projectFolder }),
      [workspaceRoot, workspaceFolder, projectFolder],
    );
    const codeRunWorkspaceId = resolveCodeRunWorkspaceId({
      readOnly,
      workspaceId: context.workspaceId,
    });
    const {
      isLoadingOlder: remoteIsLoadingOlder,
      hasOlder: remoteHasOlder,
      progressKey: remoteProgressKey,
      loadOlder: loadRemoteOlder,
    } = useHistoryPagination({
      own: historyPagination,
      serverId: resolvedServerId,
      agentId,
      toast,
    });

    const openInlineFile = useStableEvent(
      (location: WorkspaceFileLocation, disposition: OpenFileDisposition) => {
        if (onOpenWorkspaceFile) {
          onOpenWorkspaceFile({ location, disposition });
        } else if (context.workspaceId) {
          navigateToWorkspace({
            serverId: resolvedServerId,
            workspaceId: context.workspaceId,
            target: createWorkspaceFileTabTarget(location),
          });
        }
      },
    );
    const openInlineDirectory = useStableEvent((directoryPath: string) => {
      const targetPath = workspaceRoot
        ? buildAbsoluteExplorerPath({ workspaceRoot, entryPath: directoryPath })
        : directoryPath;
      onOpenWorkspaceDirectory?.(targetPath);
    });
    const openInlineOutsideDirectory = useOpenOutsideWorkspaceFolder(resolvedServerId);
    // A sleeping host can't answer the folder check, so open the file tab straight away and
    // let the file pane fall back to a saved copy or another host's copy.
    const isHostConnected = useHostRuntimeIsConnected(resolvedServerId);
    const lookupClient = isHostConnected ? client : null;
    const pickInlineFileHost = useStableEvent((path: string) =>
      pickFileHostForChat({ path, chatServerId: resolvedServerId }),
    );
    const inlinePathOpener = useMemo(
      () =>
        createInlinePathOpener({
          workspaceRoot,
          resolveRelativeFiles: true,
          client: lookupClient,
          pickHost: pickInlineFileHost,
          openFile: openInlineFile,
          openDirectory: openInlineDirectory,
          openOutsideDirectory: openInlineOutsideDirectory,
        }),
      [
        workspaceRoot,
        lookupClient,
        pickInlineFileHost,
        openInlineFile,
        openInlineDirectory,
        openInlineOutsideDirectory,
      ],
    );
    useEffect(() => {
      if (!isActive) inlinePathOpener.cancel();
      return () => inlinePathOpener.cancel();
    }, [inlinePathOpener, isActive]);
    const handleInlinePathPress = useStableEvent(
      (target: InlinePathTarget, disposition: OpenFileDisposition) => {
        if (isActive) void inlinePathOpener.open(target, disposition);
      },
    );
    const openCodeRunTerminal = useStableEvent(
      (input: { serverId: string; workspaceId: string; terminalId: string }) => {
        // A run in this chat's own workspace lives in the chat's terminal drawer.
        if (revealChatDrawerTerminal({ ...input, agentId })) return;
        navigateToWorkspace({
          serverId: input.serverId,
          workspaceId: input.workspaceId,
          target: { kind: "terminal", terminalId: input.terminalId },
        });
      },
    );

    const handleToolCallOpenFile = useStableEvent((filePath: string) => {
      handleInlinePathPress({ raw: filePath, path: filePath }, "preferred");
    });

    const handleForkAssistantTurn: AssistantTurnForkHandler = useStableEvent(
      async ({ target, boundary }) => {
        await forkAgent({
          agentId,
          agent: context,
          workspaceId: context.workspaceId,
          target,
          boundary,
        });
      },
    );

    // The in-flight turn forks with no boundary at all: `buildAgentForkContextAttachment`
    // walks back from the newest timeline row when neither boundary field is given, so the
    // fork carries everything up to now, including the response still streaming
    // in front of the user.
    const handleForkInFlightTurn: InFlightTurnForkHandler = useStableEvent(async (target) => {
      await forkAgent({
        agentId,
        agent: context,
        workspaceId: context.workspaceId,
        target,
      });
    });

    // Freeze stream presentation while this tab slot is hidden to prevent offscreen
    // cell-window and turn-lifecycle renders from background agents.
    // When isActive flips back to true, the context change triggers a re-render and
    // the component reads the current (fresh) streamItems/streamHead from props.
    const effectiveStreamItems = useRetainedValue(streamItems, isActive);
    const effectiveStreamHead = useRetainedValue(streamHead, isActive);
    // The files this agent's tool calls named: the first place a bare chat file name is looked up.
    const toolCallPathIndex = useMemo(() => createToolCallPathIndex(), []);
    const getKnownFilePaths = useStableEvent(() =>
      toolCallPathIndex(
        effectiveStreamItems,
        effectiveStreamHead ?? EMPTY_STREAM_HEAD,
        workspaceRoot,
      ),
    );
    useOfflineAutoSave({
      serverId: resolvedServerId,
      workspaceRoot,
      client,
      items: effectiveStreamItems,
      active: isActive,
    });
    const effectiveTurnPresentation = useRetainedValue(turnPresentation, isActive);
    const isTurnActive = effectiveTurnPresentation.isActive;
    const turnCollapse = useTurnCollapseControl({
      agentId,
      toolCallExpansion,
    });
    const { expandedTurnHostIds, unfoldedCallIds } = turnCollapse;
    const pendingPermissionItems = useMemo(
      () => Array.from(pendingPermissions.values()).filter((perm) => perm.agentId === agentId),
      [pendingPermissions, agentId],
    );

    const presentStream = useMemo(() => createStreamPresentation(), []);
    const presentation = useMemo(
      () =>
        presentStream({
          tail: effectiveStreamItems,
          head: effectiveStreamHead ?? EMPTY_STREAM_HEAD,
          transform: transformTimelineItem,
          display: chatDisplay,
          autoExpandReasoning,
          expandedTurnHostIds,
          unfoldedCallIds,
          isTurnActive,
          activeTurnId: effectiveTurnPresentation.turnId,
          hasPendingPermission: pendingPermissionItems.length > 0,
          hasOlderHistory: remoteHasOlder,
        }),
      [
        presentStream,
        pendingPermissionItems.length,
        effectiveStreamItems,
        effectiveStreamHead,
        transformTimelineItem,
        chatDisplay,
        autoExpandReasoning,
        expandedTurnHostIds,
        unfoldedCallIds,
        isTurnActive,
        effectiveTurnPresentation.turnId,
        remoteHasOlder,
      ],
    );
    turnCollapse.syncLiveTurn(presentation.turns.liveTurn);
    const userAttribution = useUserAttribution(resolvedServerId, presentation);
    const {
      start: historyWindowStart,
      hasLocalHistory,
      revealed: revealedHistory,
      revealLoadedHistory,
      loadOlder,
    } = useStreamHistoryWindow({
      items: presentation.tail,
      loadRemoteOlder,
    });
    const isLoadingOlder = remoteIsLoadingOlder;
    const hasOlder = hasLocalHistory || remoteHasOlder;
    const leadingPartialTurn = hasLeadingPartialTurnSummary(presentation.tail);
    const canAutoLoadOlderHistory = useMemo(
      () => !leadingPartialTurn && isLoadedHistoryWithinAutoLoadBudget(effectiveStreamItems),
      [effectiveStreamItems, leadingPartialTurn],
    );
    const progressKey = resolveOlderHistoryProgressKey(
      remoteProgressKey,
      historyWindowStart,
      hasLocalHistory,
    );

    const baseRenderModel = useMemo(() => {
      return buildAgentStreamRenderModel({
        isTurnActive,
        activeTurnStartedAt: effectiveTurnPresentation.startedAt,
        tail: presentation.tail,
        head: presentation.head,
        platform: isWeb ? "web" : "native",
        isMobileBreakpoint: isMobile,
        historyStart: historyWindowStart,
      });
    }, [
      isMobile,
      isTurnActive,
      presentation.head,
      presentation.tail,
      effectiveTurnPresentation.startedAt,
      historyWindowStart,
    ]);
    const streamLayout = useMemo(
      () =>
        layoutStream({
          strategy: streamRenderStrategy,
          isTurnActive,
          history: baseRenderModel.history,
          liveHead: baseRenderModel.segments.liveHead,
          timingByItemId: baseRenderModel.turnTiming.byItemId,
        }),
      [
        baseRenderModel.history,
        baseRenderModel.segments.liveHead,
        baseRenderModel.turnTiming.byItemId,
        isTurnActive,
        streamRenderStrategy,
      ],
    );
    const handleTimelineHistoryLoadError = useCallback(() => {
      toast?.error(t("agentStream.historyLoadFailed"));
    }, [t, toast]);
    // Chat find and the chat outline address messages, and an assistant message is a
    // group of block rows, so these hold message ids and never row ids. Only the head
    // changes per streamed delta, so the history set is keyed on mounted history alone.
    const mountedHistoryMessageIds = useMemo(
      () => new Set(baseRenderModel.history.map(getStreamItemMessageId)),
      [baseRenderModel.history],
    );
    const mountedMessageIds = useMemo(() => {
      const liveHeadMessageIds = new Set(
        baseRenderModel.segments.liveHead.map(getStreamItemMessageId),
      );
      return {
        has: (messageId: string) =>
          mountedHistoryMessageIds.has(messageId) || liveHeadMessageIds.has(messageId),
      };
    }, [baseRenderModel.segments.liveHead, mountedHistoryMessageIds]);
    const outlineRail = useChatOutlineRail();
    const outlineInset = outlineRail.inset;
    const [scrollMoves] = useState(createScrollMoves);
    const chatOutline = useChatOutline({
      agentId,
      serverId: resolvedServerId,
      timelineEpoch,
      tail: effectiveStreamItems,
      head: effectiveStreamHead,
      enabled: outlineInset > 0,
      viewportRef,
      onJumpError: handleTimelineHistoryLoadError,
      mountedHistoryMessageIds,
      revealLoadedMessage: revealLoadedHistory,
    });

    useImperativeHandle(
      ref,
      () => ({
        scrollToBottom(reason = "jump-to-bottom") {
          viewportRef.current?.scrollToBottom(reason);
        },
        scrollByPage(direction) {
          viewportRef.current?.scrollByPage?.(direction);
        },
        prepareForViewportChange() {
          viewportRef.current?.prepareForViewportChange();
        },
      }),
      [],
    );

    const getOutlineHead = useStableEvent(() => effectiveStreamHead ?? EMPTY_STREAM_HEAD);
    const cancelOutlineJump = chatOutline.cancelJump;

    const scrollToBottom = useCallback(() => {
      cancelOutlineJump();
      if (!isTimelineDetached) {
        viewportRef.current?.scrollToBottom("jump-to-bottom");
        return;
      }
      void returnToTimelineTail({
        fetchTail: () =>
          getHostRuntimeStore().fetchAgentTimeline(resolvedServerId, agentId, {
            ...planTimelineTailFetch(),
          }),
        scrollToBottom: () => viewportRef.current?.scrollToBottom("jump-to-bottom"),
        onError: handleTimelineHistoryLoadError,
      });
    }, [
      agentId,
      cancelOutlineJump,
      handleTimelineHistoryLoadError,
      isTimelineDetached,
      resolvedServerId,
    ]);

    const setInlineDetailsExpanded = useCallback(
      (itemId: string, expanded: boolean) => {
        if (!streamRenderStrategy.shouldDisableParentScrollOnInlineDetailsExpansion()) {
          return;
        }
        setExpandedInlineToolCallIds((previous) => {
          const next = new Set(previous);
          if (expanded) {
            next.add(itemId);
          } else {
            next.delete(itemId);
          }
          return next;
        });
      },
      [streamRenderStrategy],
    );

    // The summary line holds its row around this; chat find opens a turn without a hold.
    const { setTurnExpanded: expandTurn } = turnCollapse;
    // Chat find reveals a match inside a collapsed turn by opening the turn first.
    const revealLoadedMessage = useStableEvent((messageId: string): boolean => {
      const disclosureKey = presentation.turns.disclosureKeyByFoldedMessageId.get(messageId);
      if (disclosureKey && !expandedTurnHostIds.has(disclosureKey)) {
        expandTurn(disclosureKey, true);
        return true;
      }
      return revealLoadedHistory(messageId);
    });
    // Read through a stable event so a collapse rerun does not change the renderer identity;
    // nested rows are revised through `historyRowRevision`.
    const getTurnIndent = useStableEvent((layoutItem: StreamLayoutItem): TurnIndent => {
      const { nestedItemIds } = presentation.turns;
      const { item } = layoutItem;
      if (nestedItemIds.has(item.id)) {
        const below = layoutItem.belowItem;
        return below && nestedItemIds.has(below.id) ? "nested" : "lastNested";
      }
      return item.kind === "turn_summary" && item.expanded ? "openedHost" : "none";
    });

    const setToolCallGroupExpanded = toolCallExpansion.setGroupExpanded;

    const activeSegmentStartSeq = useSessionStreamStore(
      (state) =>
        state.sessions[resolvedServerId]?.agentTimelineCursor.get(agentId)?.activeSegmentStartSeq ??
        0,
    );

    const renderUserMessageItem = useCallback(
      (layoutItem: StreamLayoutItem, item: Extract<StreamItem, { kind: "user_message" }>) => {
        const canRewindPrompt =
          !readOnly && isPromptInActiveSegment(item.timelineCursor, activeSegmentStartSeq);
        const attribution = userAttribution.describe(
          item,
          layoutItem.aboveItem?.kind === "user_message" ? layoutItem.aboveItem : null,
          layoutItem.belowItem?.kind === "user_message" ? layoutItem.belowItem : null,
        );
        return (
          <ChatFindExpansion messageId={getStreamItemMessageId(item)}>
            {(_renderFullContent, findMark) => (
              <ChatNoteRowProvider
                rowId={item.id}
                messageId={getStreamItemMessageId(item)}
                role="user"
              >
                <UserMessage
                  itemId={item.id}
                  serverId={resolvedServerId}
                  agentId={agentId}
                  messageId={item.messageId}
                  clientMessageId={item.clientMessageId}
                  message={item.text}
                  findMark={findMark}
                  sender={item.sender}
                  ownerRelay={item.ownerRelay}
                  author={attribution.author}
                  images={item.images}
                  attachments={item.attachments}
                  attachmentFiles={item.attachmentFiles}
                  timestamp={item.timestamp.getTime()}
                  capabilities={canRewindPrompt ? context.capabilities : undefined}
                  client={client}
                  isFirstInGroup={layoutItem.isFirstInUserGroup || attribution.startsRun}
                  isLastInGroup={layoutItem.isLastInUserGroup || attribution.endsRun}
                  isPending={
                    item.clientMessageId !== undefined &&
                    pendingClientMessageIds.has(item.clientMessageId)
                  }
                />
              </ChatNoteRowProvider>
            )}
          </ChatFindExpansion>
        );
      },
      [
        activeSegmentStartSeq,
        context.capabilities,
        agentId,
        client,
        pendingClientMessageIds,
        readOnly,
        resolvedServerId,
        userAttribution,
      ],
    );

    const renderWithFileLinks = useCallback(
      (children: ReactNode) => (
        <AssistantFileLinkResolverProvider
          client={client}
          serverId={resolvedServerId}
          workspace={workspace}
          workspaceRoot={workspaceRoot}
          searchRoots={searchRoots}
          getKnownFilePaths={getKnownFilePaths}
          onOpenWorkspaceFile={handleInlinePathPress}
          toast={toast}
        >
          {children}
        </AssistantFileLinkResolverProvider>
      ),
      [
        client,
        getKnownFilePaths,
        handleInlinePathPress,
        resolvedServerId,
        searchRoots,
        toast,
        workspace,
        workspaceRoot,
      ],
    );

    const renderAssistantMessageItem = useCallback(
      (layoutItem: StreamLayoutItem, item: Extract<StreamItem, { kind: "assistant_message" }>) => {
        const message = (
          <ChatFindExpansion messageId={getStreamItemMessageId(item)}>
            {(renderFullContent, findMark) => (
              <ChatNoteRowProvider
                rowId={item.id}
                messageId={getStreamItemMessageId(item)}
                role="assistant"
              >
                <AssistantMessage
                  renderFullContent={renderFullContent}
                  findMark={findMark}
                  occurrenceKey={createAssistantImageOccurrenceKey({ agentId, itemId: item.id })}
                  message={item.text}
                  timestamp={item.timestamp.getTime()}
                  workspaceRoot={workspaceRoot}
                  serverId={resolvedServerId}
                  client={client}
                  spacing={layoutItem.assistantSpacing}
                  phase={layoutItem.phase}
                  itemId={item.id}
                  liveReplies={layoutItem.phase === "streaming" ? getLiveReplies() : undefined}
                />
              </ChatNoteRowProvider>
            )}
          </ChatFindExpansion>
        );
        return renderWithFileLinks(
          codeRunWorkspaceId && workspaceRoot ? (
            <CodeRunScopeProvider
              serverId={resolvedServerId}
              agentId={agentId}
              workspaceId={codeRunWorkspaceId}
              cwd={workspaceRoot}
              messageKey={item.messageId ?? item.id}
              openTerminal={openCodeRunTerminal}
            >
              {message}
            </CodeRunScopeProvider>
          ) : (
            message
          ),
        );
      },
      [
        agentId,
        client,
        codeRunWorkspaceId,
        getLiveReplies,
        openCodeRunTerminal,
        renderWithFileLinks,
        resolvedServerId,
        workspaceRoot,
      ],
    );

    const renderSingleToolCallItem = useCallback(
      (
        item: Extract<StreamItem, { kind: "tool_call" }>,
        isLastInSequence: boolean,
        options: { maxDetailHeight?: number; standalone?: boolean } = {},
      ) => {
        const { payload } = item;

        if (payload.source === "agent") {
          const data = payload.data;

          if (
            data.name === "speak" &&
            data.detail.type === "unknown" &&
            typeof data.detail.input === "string" &&
            data.detail.input.trim()
          ) {
            return (
              <SpeakMessage message={data.detail.input} timestamp={item.timestamp.getTime()} />
            );
          }

          return (
            <ToolCallSlot
              itemId={item.id}
              agentId={agentId}
              itemTimestampMs={item.timestamp.getTime()}
              onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
              toolName={data.name}
              mcp={data.mcp}
              error={data.error}
              status={data.status}
              detail={data.detail}
              cwd={context.cwd}
              serverId={resolvedServerId}
              metadata={data.metadata}
              isLastInSequence={isLastInSequence}
              onOpenFilePath={handleToolCallOpenFile}
              standalone={options.standalone}
              maxDetailHeight={options.maxDetailHeight}
            />
          );
        }

        const data = payload.data;
        return (
          <ToolCallSlot
            itemId={item.id}
            agentId={agentId}
            itemTimestampMs={item.timestamp.getTime()}
            onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
            toolName={data.toolName}
            args={data.arguments}
            result={data.result}
            status={data.status}
            isLastInSequence={isLastInSequence}
            onOpenFilePath={handleToolCallOpenFile}
            standalone={options.standalone}
            maxDetailHeight={options.maxDetailHeight}
          />
        );
      },
      [agentId, context.cwd, resolvedServerId, setInlineDetailsExpanded, handleToolCallOpenFile],
    );

    // Read through a stable event so live group updates do not change the renderer identity
    // every tick; history hosts whose group changed are revised through `historyRowRevision`.
    const getToolCallGroup = useStableEvent((hostId: string) =>
      presentation.groupsByHostId.get(hostId),
    );
    const renderToolCallItem = useCallback(
      (
        layoutItem: StreamLayoutItem,
        item: Extract<StreamItem, { kind: "tool_call" | "thought" }>,
      ) => {
        const group = getToolCallGroup(item.id);
        // Standalone non-groupable tool calls (`plan`, `speak`) keep their dedicated renderers in `renderSingleToolCallItem`.
        if (
          !group &&
          item.kind === "tool_call" &&
          !isGroupableToolCall(item, autoExpandReasoning)
        ) {
          return renderSingleToolCallItem(item, layoutItem.isLastInToolSequence);
        }
        const expanded = group ? expandedToolCallGroups.has(group.run.id) : false;
        return (
          <ToolCallRunRow
            item={item}
            group={group}
            isGroupExpanded={expanded}
            isLastInSequence={layoutItem.isLastInToolSequence}
            cwd={context.cwd}
            serverId={resolvedServerId}
            autoExpandReasoning={autoExpandReasoning}
            onGroupExpandedChange={setToolCallGroupExpanded}
            onOpenFilePath={handleToolCallOpenFile}
            onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
          >
            {group && expanded
              ? group.run.calls.map((call, index) => (
                  <React.Fragment key={call.id}>
                    {call.kind === "thought" ? (
                      // Reasoning is grouped only while Expand thinking is off, so an opened
                      // group shows each thought as a closed row like any other call.
                      <ThoughtSlot
                        itemId={call.id}
                        text={call.text}
                        status={call.status}
                        isLastInSequence={index === group.run.calls.length - 1}
                        defaultExpanded={false}
                        maxDetailHeight={TOOL_CALL_RUN_DETAIL_MAX_HEIGHT}
                        standalone={false}
                        onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
                      />
                    ) : (
                      renderSingleToolCallItem(call, index === group.run.calls.length - 1, {
                        maxDetailHeight: TOOL_CALL_RUN_DETAIL_MAX_HEIGHT,
                        standalone: false,
                      })
                    )}
                  </React.Fragment>
                ))
              : null}
          </ToolCallRunRow>
        );
      },
      [
        autoExpandReasoning,
        context.cwd,
        expandedToolCallGroups,
        getToolCallGroup,
        handleToolCallOpenFile,
        renderSingleToolCallItem,
        resolvedServerId,
        setInlineDetailsExpanded,
        setToolCallGroupExpanded,
      ],
    );

    const renderStreamItemContent = useCallback(
      (item: StreamItem, layoutItem: StreamLayoutItem) => {
        switch (item.kind) {
          case "user_message":
            if (hostTracksCompaction && isShownByCompactionLine(item, layoutItem.belowItem)) {
              return null;
            }
            return renderUserMessageItem(layoutItem, item);

          case "assistant_message": {
            const failure = readTurnFailure(item.text);
            if (failure) {
              return (
                <TurnFailureRow
                  failure={failure}
                  itemId={item.id}
                  serverId={resolvedServerId}
                  agentId={agentId}
                  readOnly={readOnly}
                />
              );
            }
            return renderAssistantMessageItem(layoutItem, item);
          }

          case "thought":
            return renderToolCallItem(layoutItem, item);

          case "tool_call":
            return renderToolCallItem(layoutItem, item);

          case "turn_summary":
            return <TurnSummaryLine item={item} onExpandedChange={expandTurn} />;

          case "notification":
            return <Notification level={item.level} message={item.message} />;

          case "todo_list":
            return <TodoListCard items={item.items} activity={item.activity} />;

          case "compaction":
            return (
              <CompactionLine
                serverId={resolvedServerId}
                agentId={agentId}
                item={item}
                isLastRow={layoutItem.belowItem === null}
              />
            );

          case "provider_switch":
            return (
              <ProviderSwitchMarker
                serverId={resolvedServerId}
                fromProvider={item.fromProvider}
                toProvider={item.toProvider}
                fromModel={item.fromModel}
                toModel={item.toModel}
                context={item.context}
              />
            );

          case "plugin":
            return renderWithFileLinks(
              <PluginTimelineItemView
                agentId={agentId}
                workspaceId={workspaceId}
                item={item}
                serverId={resolvedServerId}
              />,
            );

          default:
            return null;
        }
      },
      [
        agentId,
        hostTracksCompaction,
        readOnly,
        renderUserMessageItem,
        renderAssistantMessageItem,
        renderToolCallItem,
        renderWithFileLinks,
        expandTurn,
        resolvedServerId,
        workspaceId,
      ],
    );

    const bottomTurnFooterHost = streamLayout.auxiliaryTurnFooter;

    const renderStreamItem = useCallback<RenderStreamItem>(
      (item, layoutItem) => {
        const content = renderStreamItemContent(item, layoutItem);
        return renderStreamItemWithTurnFooter({
          content,
          layoutItem,
          turnIndent: getTurnIndent(layoutItem),
          strategy: streamRenderStrategy,
          supportsTimelineCursor: supportsAgentForkContextCursor,
          onForkAssistantTurn: readOnly ? undefined : handleForkAssistantTurn,
        });
      },
      [
        getTurnIndent,
        handleForkAssistantTurn,
        readOnly,
        renderStreamItemContent,
        streamRenderStrategy,
        supportsAgentForkContextCursor,
      ],
    );

    const hasCompactionLineLast = endsInCompactionLine({
      isCompacting: isAgentCompacting,
      isTurnActive,
      hasCompletedFooter: bottomTurnFooterHost !== null,
      latestItem: presentation.head.at(-1) ?? presentation.tail.at(-1),
    });
    const pendingPermissionsNode = useMemo(
      () =>
        renderPendingPermissionsNode({
          pendingPermissions: hidesPermissionCards ? [] : pendingPermissionItems,
          serverId: resolvedServerId,
        }),
      [hidesPermissionCards, pendingPermissionItems, resolvedServerId],
    );
    const turnFooterNode = useMemo(() => {
      if (hasCompactionLineLast) return <View style={stylesheet.compactionFooter} />;
      return isTurnActive || bottomTurnFooterHost ? (
        <TurnFooter
          isRunning={isTurnActive}
          isAwaitingMessages={effectiveTurnPresentation.isAwaitingMessages}
          inFlightTurnStartedAt={baseRenderModel.turnTiming.runningStartedAt}
          waitingOn={waitingOn}
          host={bottomTurnFooterHost}
          strategy={streamRenderStrategy}
          supportsTimelineCursor={supportsAgentForkContextCursor}
          onForkAssistantTurn={readOnly ? undefined : handleForkAssistantTurn}
          onForkInFlightTurn={readOnly ? undefined : handleForkInFlightTurn}
        />
      ) : null;
    }, [
      handleForkAssistantTurn,
      handleForkInFlightTurn,
      hasCompactionLineLast,
      readOnly,
      isTurnActive,
      effectiveTurnPresentation.isAwaitingMessages,
      baseRenderModel.turnTiming.runningStartedAt,
      waitingOn,
      bottomTurnFooterHost,
      streamRenderStrategy,
      supportsAgentForkContextCursor,
    ]);
    const renderModel = useMemo<AgentStreamRenderModel>(() => {
      return {
        ...baseRenderModel,
        boundary: baseRenderModel.boundary,
        auxiliary: {
          pendingPermissions: pendingPermissionsNode,
          turnFooter: turnFooterNode,
        },
      };
    }, [baseRenderModel, pendingPermissionsNode, turnFooterNode]);

    const emptyStateStyle = useMemo(() => [stylesheet.emptyState, stylesheet.contentWrapper], []);
    const scrollToBottomOffset = resolveBottomOverlayControlOffset(bottomOverlayControlClearance);
    const listEmptyComponent = useMemo(
      () =>
        renderListEmptyComponent({
          renderModel,
          emptyStateStyle,
          emptyText: emptyText ?? t("agentStream.empty"),
        }),
      [renderModel, emptyStateStyle, emptyText, t],
    );

    const { boundary, auxiliary } = renderModel;

    const layoutHistoryItemById = useMemo(() => {
      const itemById = new Map<string, StreamLayoutItem>();
      for (const item of streamLayout.history) {
        itemById.set(item.item.id, item);
      }
      return itemById;
    }, [streamLayout.history]);

    const layoutLiveHeadItemById = useMemo(() => {
      const itemById = new Map<string, StreamLayoutItem>();
      for (const item of streamLayout.liveHead) {
        itemById.set(item.item.id, item);
      }
      return itemById;
    }, [streamLayout.liveHead]);

    const findItems = useMemo(
      () => [...effectiveStreamItems, ...(effectiveStreamHead ?? [])],
      [effectiveStreamItems, effectiveStreamHead],
    );
    // A web app that just started cannot draw Markdown yet. Answers without a height would put the
    // chat somewhere it does not stay, so it is drawn once they have one.
    const isTextReady = useMarkdownParserReady();
    const readingPlace = useReadingPlace({
      serverId: resolvedServerId,
      workspaceId: context.workspaceId,
      agentId,
      active: isActive,
      epoch: timelineEpoch,
      items: findItems,
      followingEnd: turnCollapse.followingEnd,
      viewportRef,
      shownMessageIds: mountedMessageIds,
      revealLoadedMessage,
    });
    const jumpToPrompt = useStableEvent((seq: number) => {
      readingPlace.leave();
      chatOutline.jumpToPrompt(seq);
    });
    // Not a stable event: a listener that arrives late hears the state by its new identity
    // (`useInitialHistoryVisibilityReport`).
    const { onShown } = readingPlace;
    const handleInitialHistoryVisibilityChange = useCallback(
      (visible: boolean) => {
        onInitialHistoryVisibilityChange?.(visible);
        onShown(visible);
      },
      [onInitialHistoryVisibilityChange, onShown],
    );

    const handleReadingPositionChange = useStableEvent((rowId: string | null) => {
      const row =
        rowId === null
          ? undefined
          : (layoutHistoryItemById.get(rowId) ?? layoutLiveHeadItemById.get(rowId));
      const seq = row?.item.timelineCursor?.seq ?? null;
      chatOutline.reportReadingPosition(seq);
      readingPlace.report(seq);
    });

    const renderHistoryRow = useCallback(
      (item: StreamItem) =>
        renderStreamRow({
          item,
          layoutItemById: layoutHistoryItemById,
          renderStreamItem,
          viewportRef,
        }),
      [layoutHistoryItemById, renderStreamItem],
    );

    const renderHistoryVirtualizedRow = useCallback<
      StreamSegmentRenderers["renderHistoryVirtualizedRow"]
    >((item) => renderHistoryRow(item), [renderHistoryRow]);
    const renderHistoryMountedRow = useCallback<StreamSegmentRenderers["renderHistoryMountedRow"]>(
      (item) => renderHistoryRow(item),
      [renderHistoryRow],
    );
    // useStableEvent keeps the function reference stable across flushes.
    // layoutLiveHeadItemById and renderStreamItem are read from the ref at call time,
    // so the live-head render always uses the latest layout without causing renderers
    // to be a new object on every text-chunk flush.
    const renderLiveHeadRow: StreamSegmentRenderers["renderLiveHeadRow"] = useStableEvent(
      (item: StreamItem) =>
        renderStreamRow({
          item,
          layoutItemById: layoutLiveHeadItemById,
          renderStreamItem,
          viewportRef,
        }),
    );
    const insideChatFooter = useInsidePluginChatFooter();
    const hasChatFooterItems = useInstalledPlugins().some(
      (plugin) => plugin.serverId === resolvedServerId && plugin.chatFooterItems.length > 0,
    );
    const pluginFooters = useMemo(
      () =>
        !readOnly && !insideChatFooter && hasChatFooterItems ? (
          <PluginChatFooterItems
            agentId={agentId}
            workspaceId={workspaceId}
            serverId={resolvedServerId}
          />
        ) : null,
      [readOnly, insideChatFooter, hasChatFooterItems, agentId, workspaceId, resolvedServerId],
    );
    const renderLiveAuxiliary = useCallback<StreamSegmentRenderers["renderLiveAuxiliary"]>(
      () =>
        renderLiveAuxiliaryNode({
          pendingPermissions: auxiliary.pendingPermissions,
          turnFooter: auxiliary.turnFooter,
        }),
      [auxiliary.pendingPermissions, auxiliary.turnFooter],
    );
    // Padding under the content, not a footer row: an idle chat then has no footer to lay out.
    const bottomOverlayInset = resolveBottomOverlayTailInset({
      requiredTailClearance: bottomOverlayTailClearance,
      existingTailSpacing:
        auxiliary.turnFooter && !auxiliary.pendingPermissions ? TURN_FOOTER_BOTTOM_SPACING : 0,
    });

    const renderers = useMemo<StreamSegmentRenderers>(
      () => ({
        renderHistoryVirtualizedRow,
        renderHistoryMountedRow,
        renderLiveHeadRow,
        renderLiveAuxiliary,
      }),
      [
        renderHistoryVirtualizedRow,
        renderHistoryMountedRow,
        renderLiveHeadRow,
        renderLiveAuxiliary,
      ],
    );

    const streamScrollEnabled =
      !streamRenderStrategy.shouldDisableParentScrollOnInlineDetailsExpansion() ||
      expandedInlineToolCallIds.size === 0;
    const { nestedItemIds } = presentation.turns;
    const historyRowRevision = useMemo(
      () => ({
        contentById: {
          has: (id: string) => presentation.historyGroupUpdatesByHostId.has(id),
        },
        displayStateById: {
          // An opened lone call also marks its future group open; that row stays unrevised
          // until a group actually forms there.
          has: (id: string) =>
            (expandedToolCallGroups.has(id) && getToolCallGroup(id) !== undefined) ||
            nestedItemIds.has(id),
        },
        globalDisplayState: isMobile,
      }),
      [
        expandedToolCallGroups,
        getToolCallGroup,
        isMobile,
        nestedItemIds,
        presentation.historyGroupUpdatesByHostId,
      ],
    );

    const heldLabels = useHeldQuestionLabels(resolvedServerId, agentId);
    const elsewhereQuestions = useElsewhereQuestionMarks(resolvedServerId, agentId);
    // A withdrawn question's gray line jumps to the question that replaced it.
    const jumpToQuestion = useStableEvent((label: string) => {
      const messageId = findQuestionMessageId(findItems, label);
      if (!messageId) {
        toast?.show(t("questions.notLoaded", { label }));
        return;
      }
      jumpToQuestionMessage({
        messageId,
        label,
        viewportRef,
        revealLoadedMessage,
        isMounted: mountedMessageIds.has,
      });
    });
    return (
      <PluginMarkdownSurface
        serverId={resolvedServerId}
        {...codeBlockPlace({ agentId, context, workspace, readOnly })}
      >
        <ChatNotesFindScope
          agentId={agentId}
          serverId={resolvedServerId}
          workspaceId={context.workspaceId}
          epoch={timelineEpoch}
          rewindSeq={timelineRewindSeq}
          items={findItems}
          viewportRef={viewportRef}
          revealLoadedMessage={revealLoadedMessage}
          visibleMessageIds={mountedMessageIds}
          onLeaveForMatch={readingPlace.leave}
          bottomInset={scrollToBottomOffset}
        >
          <ChatScopes
            jumpToQuestion={jumpToQuestion}
            heldLabels={heldLabels}
            elsewhere={elsewhereQuestions}
            serverId={resolvedServerId}
            agentId={agentId}
          >
            <ToolCallSheetProvider tail={effectiveStreamItems} head={effectiveStreamHead}>
              <AssistantSelectionCopySurface style={stylesheet.container}>
                <MessageRowScopes
                  toolCallExpansion={toolCallExpansion}
                  userMessageExpansion={userMessageExpansion}
                >
                  {isTextReady &&
                    streamRenderStrategy.render({
                      readingRowReplacements: presentation.readingRowReplacements,
                      agentId,
                      segments: renderModel.segments,
                      historyRowRevision,
                      revealedHistory,
                      liveHeadRowRevision: expandedToolCallGroups,
                      boundary,
                      renderers,
                      listEmptyComponent,
                      pluginFooters,
                      viewportRef,
                      routeBottomAnchorRequest,
                      isAuthoritativeHistoryReady,
                      isInitialHistoryLoading,
                      revealInitialHistory,
                      suppressInitialHide,
                      onInitialHistoryVisibilityChange: handleInitialHistoryVisibilityChange,
                      onNearBottomChange: nearBottom.set,
                      onFollowingEndChange: turnCollapse.followingEnd.set,
                      onReadingPositionChange: handleReadingPositionChange,
                      onScrollOffset: scrollMoves.report,
                      onNearHistoryStart: loadOlder,
                      isLoadingOlderHistory: isLoadingOlder,
                      hasOlderHistory: hasOlder,
                      isLocalHistoryReveal: hasLocalHistory,
                      canAutoLoadOlderHistory,
                      olderHistoryProgressKey: progressKey,
                      scrollEnabled: streamScrollEnabled,
                      listStyle: stylesheet.list,
                      baseListContentContainerStyle: isMobile
                        ? stylesheet.listContentContainerCompact
                        : stylesheet.listContentContainerWide,
                      forwardListContentContainerStyle: stylesheet.forwardListContentContainer,
                      contentMaxWidth,
                      outlineInset,
                      bottomOverlayInset,
                    })}
                </MessageRowScopes>
                <ChatOutline
                  inset={outlineInset}
                  prompts={chatOutline.prompts}
                  activePrompt={chatOutline.activePrompt}
                  serverId={resolvedServerId}
                  agentId={agentId}
                  epoch={timelineEpoch}
                  rewindSeq={timelineRewindSeq}
                  tail={effectiveStreamItems}
                  getHead={getOutlineHead}
                  hasOlder={remoteHasOlder}
                  hasNewer={isTimelineDetached}
                  reading={chatOutline.readingRow}
                  moves={scrollMoves}
                  nearBottom={nearBottom}
                  viewportRef={viewportRef}
                  bottomOffset={scrollToBottomOffset}
                  onJump={jumpToPrompt}
                  onCancelJump={chatOutline.cancelJump}
                />
                <ScrollToBottomButton
                  nearBottom={nearBottom}
                  isTimelineDetached={isTimelineDetached}
                  bottomOffset={scrollToBottomOffset}
                  onPress={scrollToBottom}
                  corner={isMobile}
                  tail={effectiveStreamItems}
                  head={effectiveStreamHead ?? EMPTY_STREAM_HEAD}
                />
              </AssistantSelectionCopySurface>
            </ToolCallSheetProvider>
          </ChatScopes>
        </ChatNotesFindScope>
      </PluginMarkdownSurface>
    );
  },
);

/** What the stream's rows read: their spacing, and which tool calls and prompts are open. */
function MessageRowScopes({
  toolCallExpansion,
  userMessageExpansion,
  children,
}: {
  toolCallExpansion: ComponentProps<typeof ToolCallExpansionContext.Provider>["value"];
  userMessageExpansion: ComponentProps<typeof UserMessageExpansionContext.Provider>["value"];
  children: ReactNode;
}) {
  return (
    <MessageOuterSpacingProvider disableOuterSpacing>
      <ToolCallExpansionContext.Provider value={toolCallExpansion}>
        <UserMessageExpansionContext.Provider value={userMessageExpansion}>
          {children}
        </UserMessageExpansionContext.Provider>
      </ToolCallExpansionContext.Provider>
    </MessageOuterSpacingProvider>
  );
}

/** What a chat's messages read about their chat: its questions, and where Mark up sends to. */
function ChatScopes({
  jumpToQuestion,
  heldLabels,
  elsewhere,
  serverId,
  agentId,
  children,
}: ComponentProps<typeof ChatQuestionsProvider>) {
  return (
    <ChatQuestionsProvider
      jumpToQuestion={jumpToQuestion}
      heldLabels={heldLabels}
      elsewhere={elsewhere}
      serverId={serverId}
      agentId={agentId}
    >
      <MarkUpChatProvider serverId={serverId} agentId={agentId}>
        {children}
      </MarkUpChatProvider>
    </ChatQuestionsProvider>
  );
}

/** Chat notes and find share the viewport and the loaded rows, so they wrap the stream together. */
function ChatNotesFindScope({
  workspaceId,
  children,
  ...find
}: ChatFindProps & { workspaceId: ComponentProps<typeof ChatNotesProvider>["workspaceId"] }) {
  return (
    <ChatNotesProvider serverId={find.serverId} agentId={find.agentId} workspaceId={workspaceId}>
      <ChatFind {...find}>
        <ChatNotesSurface
          viewportRef={find.viewportRef}
          revealLoadedMessage={find.revealLoadedMessage}
          visibleMessageIds={find.visibleMessageIds}
        >
          {children}
        </ChatNotesSurface>
      </ChatFind>
    </ChatNotesProvider>
  );
}

function agentCapabilityFlagsEqual(
  left: AgentCapabilityFlags | undefined,
  right: AgentCapabilityFlags | undefined,
): boolean {
  return AGENT_CAPABILITY_FLAG_KEYS.every((key) => left?.[key] === right?.[key]);
}

function collectAgentProjectPlacementDiffs(
  left: AgentScreenAgent["projectPlacement"],
  right: AgentScreenAgent["projectPlacement"],
): string[] {
  const reasons: string[] = [];
  if (left?.checkout?.cwd !== right?.checkout?.cwd) {
    reasons.push("agent.projectPlacement.checkout.cwd");
  }
  if (left?.checkout?.isGit !== right?.checkout?.isGit) {
    reasons.push("agent.projectPlacement.checkout.isGit");
  }
  if (left?.projectName !== right?.projectName) {
    reasons.push("agent.projectPlacement.projectName");
  }
  if (left?.projectKey !== right?.projectKey) {
    reasons.push("agent.projectPlacement.projectKey");
  }
  return reasons;
}

function collectAgentSetupDiffs(left: AgentScreenAgent, right: AgentScreenAgent): string[] {
  const reasons: string[] = [];
  if (left.provider !== right.provider) reasons.push("agent.provider");
  if (left.currentModeId !== right.currentModeId) reasons.push("agent.currentModeId");
  if (left.model !== right.model) reasons.push("agent.model");
  if (left.thinkingOptionId !== right.thinkingOptionId) {
    reasons.push("agent.thinkingOptionId");
  }
  if (left.runtimeInfo?.modeId !== right.runtimeInfo?.modeId) {
    reasons.push("agent.runtimeInfo.modeId");
  }
  if (left.runtimeInfo?.model !== right.runtimeInfo?.model) {
    reasons.push("agent.runtimeInfo.model");
  }
  if (left.runtimeInfo?.thinkingOptionId !== right.runtimeInfo?.thinkingOptionId) {
    reasons.push("agent.runtimeInfo.thinkingOptionId");
  }
  if (left.options !== right.options) reasons.push("agent.options");
  if (left.controls !== right.controls) reasons.push("agent.controls");
  return reasons;
}

function collectAgentScreenAgentDiffs(left: AgentScreenAgent, right: AgentScreenAgent): string[] {
  const reasons: string[] = [];
  if (left.serverId !== right.serverId) reasons.push("agent.serverId");
  if (left.id !== right.id) reasons.push("agent.id");
  if (left.workspaceId !== right.workspaceId) reasons.push("agent.workspaceId");
  if (left.status !== right.status) reasons.push("agent.status");
  if (left.cwd !== right.cwd) reasons.push("agent.cwd");
  if (!agentCapabilityFlagsEqual(left.capabilities, right.capabilities)) {
    reasons.push("agent.capabilities");
  }
  if (left.lastError !== right.lastError) reasons.push("agent.lastError");
  reasons.push(...collectAgentSetupDiffs(left, right));
  reasons.push(...collectAgentProjectPlacementDiffs(left.projectPlacement, right.projectPlacement));
  return reasons;
}

function bottomAnchorRouteRequestsEqual(
  left: BottomAnchorRouteRequest | null | undefined,
  right: BottomAnchorRouteRequest | null | undefined,
): boolean {
  return (
    left?.agentId === right?.agentId &&
    left?.reason === right?.reason &&
    left?.requestKey === right?.requestKey
  );
}

function historyPaginationPropsEqual(
  left: AgentStreamViewProps["historyPagination"],
  right: AgentStreamViewProps["historyPagination"],
): boolean {
  return (
    left?.hasOlder === right?.hasOlder &&
    left?.isLoadingOlder === right?.isLoadingOlder &&
    left?.progressKey === right?.progressKey &&
    left?.onLoadOlder === right?.onLoadOlder
  );
}

const STREAM_VIEW_SHALLOW_PROPS = [
  "agentId",
  "serverId",
  "workspace",
  "streamItems",
  "streamHead",
  "pendingPermissions",
  "pendingMessageSubmissions",
  "turnPresentation",
  "isAuthoritativeHistoryReady",
  "isInitialHistoryLoading",
  "revealInitialHistory",
  "suppressInitialHide",
  "onInitialHistoryVisibilityChange",
  "bottomOverlayTailClearance",
  "bottomOverlayControlClearance",
  "toast",
  "onOpenWorkspaceFile",
  "onOpenWorkspaceDirectory",
  "readOnly",
  "emptyText",
  "hidesPermissionCards",
] as const satisfies ReadonlyArray<keyof AgentStreamViewProps>;

function agentStreamViewPropsEqual(
  left: AgentStreamViewProps,
  right: AgentStreamViewProps,
): boolean {
  const reasons: string[] = [];
  for (const prop of STREAM_VIEW_SHALLOW_PROPS) {
    if (left[prop] !== right[prop]) {
      reasons.push(prop);
    }
  }
  reasons.push(...collectAgentScreenAgentDiffs(left.context, right.context));
  if (
    !bottomAnchorRouteRequestsEqual(left.routeBottomAnchorRequest, right.routeBottomAnchorRequest)
  ) {
    reasons.push("routeBottomAnchorRequest");
  }
  if (!historyPaginationPropsEqual(left.historyPagination, right.historyPagination)) {
    reasons.push("historyPagination");
  }
  recordRenderProfileReasons(`AgentStreamView:${right.agentId}`, reasons);
  return reasons.length === 0;
}

const AgentStreamViewInScope = forwardRef<AgentStreamViewHandle, AgentStreamViewProps>(
  function AgentStreamViewInScope(props, ref) {
    return (
      <ChatWorksScope
        serverId={props.serverId ?? props.context.serverId ?? ""}
        agentId={props.agentId}
        isTurnActive={props.turnPresentation.isActive}
      >
        <AgentStreamViewComponent ref={ref} {...props} />
      </ChatWorksScope>
    );
  },
);

export const AgentStreamView = memo(AgentStreamViewInScope, agentStreamViewPropsEqual);
AgentStreamView.displayName = "AgentStreamView";

interface ToolCallSlotProps extends Omit<
  ComponentProps<typeof ToolCall>,
  "onInlineDetailsExpandedChange"
> {
  itemId: string;
  agentId?: string;
  itemTimestampMs?: number;
  onInlineDetailsExpandedChangeByItemId: (itemId: string, expanded: boolean) => void;
}

interface ThoughtSlotProps {
  itemId: string;
  onInlineDetailsExpandedChangeByItemId: (itemId: string, expanded: boolean) => void;
  text: string;
  status: Extract<StreamItem, { kind: "thought" }>["status"];
  isLastInSequence: boolean;
  defaultExpanded: boolean;
  standalone?: boolean;
  maxDetailHeight?: number;
}

// Reasoning text is paced the same way assistant text is; see @/hooks/use-revealed-text.
function ThoughtSlot({
  itemId,
  onInlineDetailsExpandedChangeByItemId,
  text,
  status,
  isLastInSequence,
  defaultExpanded,
  standalone,
  maxDetailHeight,
}: ThoughtSlotProps) {
  const revealedText = useRevealedText(text, status === "ready" ? "complete" : "streaming");
  return (
    <ToolCallSlot
      itemId={itemId}
      onInlineDetailsExpandedChangeByItemId={onInlineDetailsExpandedChangeByItemId}
      toolName="thinking"
      args={revealedText.trimEnd()}
      status={status === "ready" ? "completed" : "executing"}
      isLastInSequence={isLastInSequence}
      defaultExpanded={defaultExpanded}
      standalone={standalone}
      maxDetailHeight={maxDetailHeight}
      forceInline={defaultExpanded}
    />
  );
}

function ToolCallSlot({
  itemId,
  agentId,
  itemTimestampMs,
  onInlineDetailsExpandedChangeByItemId,
  ...rest
}: ToolCallSlotProps) {
  const handleExpandedChange = useCallback(
    (expanded: boolean) => onInlineDetailsExpandedChangeByItemId(itemId, expanded),
    [onInlineDetailsExpandedChangeByItemId, itemId],
  );
  const occurrenceContext = useMemo(
    () => ({
      occurrenceKey: agentId ? createAssistantImageOccurrenceKey({ agentId, itemId }) : undefined,
      itemTimestampMs,
    }),
    [agentId, itemId, itemTimestampMs],
  );
  return (
    <MarkdownOccurrenceContext.Provider value={occurrenceContext}>
      <ToolCall {...rest} itemId={itemId} onInlineDetailsExpandedChange={handleExpandedChange} />
    </MarkdownOccurrenceContext.Provider>
  );
}

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const ThemedCheckIcon = withUnistyles(Check);
const ThemedXIcon = withUnistyles(X);

const primaryColorMapping = (theme: Theme) => ({
  color: theme.colors.foreground,
});
const mutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});

const passedOverStyle = () => [
  permissionStyles.optionButton,
  permissionStyles.optionButtonPassedOver,
];

const pressableStyle = ({
  pressed,
  hovered = false,
}: PressableStateCallbackType & { hovered?: boolean }) => [
  permissionStyles.optionButton,
  hovered ? permissionStyles.optionButtonHovered : null,
  pressed ? permissionStyles.optionButtonPressed : null,
];

interface PermissionActionButtonProps {
  action: AgentPermissionAction;
  /** His answer is on its way to the host. */
  isSending: boolean;
  /** Another answer waits for the host. */
  isPassedOver: boolean;
  isLocked: boolean;
  isPrimary: boolean;
  /** Null draws the label alone, from the left like every row of a list. */
  Icon: typeof ThemedCheckIcon | null;
  testID: string;
  onPress: (action: AgentPermissionAction) => void;
}

function PermissionActionButton({
  action,
  isSending,
  isPassedOver,
  isLocked,
  isPrimary,
  Icon,
  testID,
  onPress,
}: PermissionActionButtonProps) {
  const handlePress = useCallback(() => onPress(action), [onPress, action]);
  const optionTextStyle = isPrimary
    ? [permissionStyles.optionText, permissionStyles.optionTextPrimary]
    : permissionStyles.optionText;
  const colorMapping = isPrimary ? primaryColorMapping : mutedColorMapping;
  return (
    <Pressable
      accessibilityRole="button"
      testID={testID}
      style={isPassedOver ? passedOverStyle : pressableStyle}
      onPress={handlePress}
      disabled={isLocked}
    >
      {isSending ? (
        <ThemedLoadingSpinner size="small" uniProps={colorMapping} />
      ) : (
        <View style={[permissionStyles.optionContent, Icon ? null : permissionStyles.optionInList]}>
          {Icon ? (
            <View style={permissionStyles.optionIcon}>
              <Icon size={14} uniProps={colorMapping} />
            </View>
          ) : null}
          <Text style={optionTextStyle}>{action.label}</Text>
        </View>
      )}
    </Pressable>
  );
}

/** A pending permission or question box, as the chat shows it. Needs you draws the same card. */
export function PermissionRequestCard({
  permission,
  serverId,
  isUncapped,
}: {
  permission: PendingPermission;
  serverId: string;
  /** A box of questions is as high as its words: the screen around it scrolls the whole card. */
  isUncapped?: boolean;
}) {
  const { t } = useTranslation();
  const isMobile = useIsCompactFormFactor();

  const { request } = permission;
  const client = useHostRuntimeClient(serverId);
  const given = usePermissionAnswer(serverId, permission);
  const { isPlanRequest, title, description, detail, actions, planMarkdown } = given;
  const { answer, isLocked, pickedActionId, respond, takeAction } = given;

  // Several ways to say yes are a list to pick from: one per row, with no mark that reads as picked.
  const isChoiceList = actions.filter((action) => action.behavior === "allow").length > 1;
  const optionsContainerStyle = useMemo(
    () => [
      permissionStyles.optionsContainer,
      !isMobile && !isChoiceList && permissionStyles.optionsContainerDesktop,
    ],
    [isChoiceList, isMobile],
  );

  const occurrenceContext = useMemo(
    () => ({
      occurrenceKey: createAssistantImageOccurrenceKey({
        agentId: permission.agentId,
        itemId: `permission:${permission.request.id}`,
      }),
    }),
    [permission.agentId, permission.request.id],
  );

  const { cancel } = given;
  const notice = useMemo(
    () => <PermissionAnswerNotice serverId={serverId} answer={answer} onCancel={cancel} />,
    [answer, cancel, serverId],
  );

  if (request.kind === "question") {
    return (
      <MarkdownOccurrenceContext.Provider value={occurrenceContext}>
        <QuestionFormCard
          permission={permission}
          onRespond={respond}
          isLocked={isLocked}
          isSending={answer?.status === "sending"}
          given={answer?.given.kind === "questions" ? answer.given : null}
          notice={notice}
          client={client}
          onDraftChange={given.saveDraft}
          isUncapped={isUncapped}
        />
      </MarkdownOccurrenceContext.Provider>
    );
  }

  const footer = (
    <>
      <Text testID="permission-request-question" style={permissionStyles.question}>
        {t("agentStream.permission.question")}
      </Text>

      <View style={optionsContainerStyle}>
        {actions.map((action) => {
          const isAllow = action.behavior === "allow";
          const isPrimary = action.variant === "primary" || (isChoiceList && isAllow);
          const isPicked = pickedActionId === action.id;
          const allowIcon = isChoiceList ? null : ThemedCheckIcon;
          const Icon = isAllow ? allowIcon : ThemedXIcon;

          return (
            <PermissionActionButton
              key={action.id}
              action={action}
              isSending={isPicked && answer?.status === "sending"}
              isPassedOver={!isPicked && answer?.status === "waiting"}
              isLocked={isLocked}
              isPrimary={isPrimary}
              Icon={Icon}
              testID={permissionActionTestId(action)}
              onPress={takeAction}
            />
          );
        })}
      </View>
      {notice}
    </>
  );

  if (isPlanRequest && planMarkdown) {
    return (
      <MarkdownOccurrenceContext.Provider value={occurrenceContext}>
        <PlanCard
          title={title}
          description={description}
          text={planMarkdown}
          outcome="pending"
          footer={footer}
          testID="permission-plan-card"
          disableOuterSpacing
        />
      </MarkdownOccurrenceContext.Provider>
    );
  }

  return (
    <MarkdownOccurrenceContext.Provider value={occurrenceContext}>
      <View style={permissionStyles.container}>
        <Text style={permissionStyles.title}>{title}</Text>

        {description ? <Text style={permissionStyles.description}>{description}</Text> : null}

        {planMarkdown ? (
          <PlanCard
            title={t("agentStream.permission.proposedPlan")}
            text={planMarkdown}
            testID="permission-plan-card"
            disableOuterSpacing
          />
        ) : null}

        {!isPlanRequest ? (
          <ToolCallDetailsContent detail={detail} maxHeight={200} hideWhenEmpty />
        ) : null}

        {footer}
      </View>
    </MarkdownOccurrenceContext.Provider>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  compactionFooter: {
    height: TURN_FOOTER_BOTTOM_SPACING,
  },
  container: {
    flex: 1,
    backgroundColor: theme.colors.canvas,
  },
  contentWrapper: {
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    alignSelf: "center",
    paddingHorizontal: theme.spacing[2],
  },
  listContentContainerCompact: {
    paddingVertical: 0,
    flexGrow: 1,
    paddingHorizontal: theme.spacing[3],
  },
  listContentContainerWide: {
    paddingVertical: 0,
    flexGrow: 1,
    paddingHorizontal: theme.spacing[4],
  },
  forwardListContentContainer: {
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[4],
  },
  list: {
    flex: 1,
  },
  streamItemWrapper: {
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    alignSelf: "center",
    paddingHorizontal: theme.spacing[2],
  },
  emptyState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: theme.spacing[12],
  },
  permissionsContainer: {
    gap: theme.spacing[2],
  },
  listHeaderContent: {
    gap: theme.spacing[3],
  },
  syncingIndicator: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    paddingLeft: theme.spacing[2],
  },
  syncingIndicatorText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  emptyStateText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  scrollToBottomContainer: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
  },
  scrollToBottomButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: theme.colors.surface2,
    alignItems: "center",
    justifyContent: "center",
    ...theme.shadow.sm,
  },
  scrollToBottomCorner: {
    position: "absolute",
    right: theme.spacing[4],
  },
  scrollToBottomCornerButton: {
    width: 40,
    height: 40,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    alignItems: "center",
    justifyContent: "center",
    ...theme.shadow.sm,
  },
  scrollToBottomCount: {
    position: "absolute",
    top: -6,
    right: -6,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  scrollToBottomCountText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.accentForeground,
  },
  scrollToBottomIcon: {
    color: theme.colors.foreground,
  },
}));

const permissionStyles = StyleSheet.create((theme) => ({
  container: {
    marginVertical: theme.spacing[3],
    padding: theme.spacing[3],
    borderRadius: theme.spacing[2],
    borderWidth: 1,
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
  },
  title: {
    fontSize: theme.fontSize.base,
    lineHeight: textLine(theme, 22),
    color: theme.colors.foreground,
  },
  description: {
    fontSize: theme.fontSize.base,
    lineHeight: textLine(theme, 20),
    color: theme.colors.foregroundMuted,
  },
  section: {
    gap: theme.spacing[2],
  },
  sectionTitle: {
    fontSize: theme.fontSize.sm,
  },
  question: {
    fontSize: theme.fontSize.base,
    marginTop: theme.spacing[1],
    marginBottom: theme.spacing[1],
    color: theme.colors.foregroundMuted,
  },
  optionsContainer: {
    gap: theme.spacing[2],
  },
  optionsContainerDesktop: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-start",
    alignItems: "center",
    width: "100%",
  },
  // Buttons sit in a wrapping row on desktop. Capping them at the row width lets a long
  // option label wrap inside its button instead of running past the card.
  optionButton: {
    maxWidth: "100%",
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    borderWidth: theme.borderWidth[1],
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.borderAccent,
  },
  optionButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  optionButtonPressed: {
    opacity: 0.9,
  },
  optionButtonPassedOver: {
    opacity: 0.5,
  },
  optionContent: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  optionInList: {
    alignSelf: "flex-start",
  },
  // Keeps the icon at full size when the label beside it wraps.
  optionIcon: {
    flexShrink: 0,
  },
  optionText: {
    flexShrink: 1,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  optionTextPrimary: {
    color: theme.colors.foreground,
  },
}));

interface StreamItemWrapperProps {
  gapBelow: number;
  turnIndent: TurnIndent;
  children: ReactNode;
}

function StreamItemWrapper({ gapBelow, turnIndent, children }: StreamItemWrapperProps) {
  const wrapperStyle = useMemo(
    () => [
      stylesheet.streamItemWrapper,
      { marginBottom: turnIndent === "nested" || turnIndent === "openedHost" ? 0 : gapBelow },
    ],
    [gapBelow, turnIndent],
  );
  const gapStyle = useMemo(() => ({ paddingBottom: gapBelow }), [gapBelow]);
  switch (turnIndent) {
    case "none":
    case "openedHost":
      return (
        <View style={wrapperStyle}>
          {children}
          {turnIndent === "openedHost" ? <IndentRail style={gapStyle} /> : null}
        </View>
      );
    case "nested":
      return (
        <View style={wrapperStyle}>
          <IndentRail style={gapStyle}>{children}</IndentRail>
        </View>
      );
    case "lastNested":
      return (
        <View style={wrapperStyle}>
          <IndentRail>{children}</IndentRail>
        </View>
      );
  }
}
