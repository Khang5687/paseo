import type { AgentAddress } from "@getpaseo/protocol/addresses";
import { isAgentBusy, isAgentTurnRunning } from "@getpaseo/protocol/agent-state-bucket";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import type { View } from "react-native";
import { useAgentQueue } from "@/agent-queue";
import {
  BackgroundWorkTrack,
  createHostBackgroundWorkModel,
  formatTodoSteps,
} from "@/background-work";
import type { AgentBackgroundWorkSummary } from "@getpaseo/protocol/messages";
import { WorkspaceDiffStatPill } from "@/composer/diff-stat-pill";
import { ComposerQueuePill } from "@/composer/queue/pill";
import { AgentTaskList } from "@/composer/task-list";
import { ComposerTrackBar } from "@/composer/tracks";
import { useWorkspaceHasDiffStat } from "@/composer/workspace-diff-stat";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useSettings } from "@/hooks/use-settings";
import { usePaneContext } from "@/panels/pane-context";
import {
  FailedComposerCardsPill,
  PluginComposerPillItems,
  PluginComposerPills,
  useHasPluginComposerPillItems,
  useHasPluginComposerPills,
} from "@/plugins";
import { useHasFailedComposerCards } from "@/plugins/composer-cards/failed-cards";
import { WaitingCommandsTrack } from "@/needs-you/waiting-commands-track";
import { OpenQuestionsTrack } from "@/questions/questions-track";
import { useHostFeatureAvailability } from "@/runtime/host-features";
import { AgentHeartbeatsTrack } from "@/schedules/agent-heartbeats-track";
import { useHasAgentHeartbeats } from "@/schedules/live-heartbeats";
import { selectAgentTurnPresentation, useSessionStore } from "@/stores/session-store";
import { useShallow } from "zustand/shallow";
import {
  useArchiveFinishedSubagents,
  useArchiveProviderSubagent,
  useArchiveSubagent,
  useDetachSubagent,
  useHasSubagentsForParent,
  useRefreshProviderSubagents,
  useSubagentSheetTab,
  useSubagentsForParent,
} from "@/subagents";
import { ParentAgentPill } from "@/subagents/parent";
import { SubagentsTrack } from "@/subagents/track";
import { isInOtherWorkspace } from "@/subagents/workspace-meta";
import type { TodoEntry } from "@/types/stream";
import { confirmArchive } from "@/utils/archive-confirm";
import { SideTopicsChip } from "@/side-topics/chip";
import { openSideTopics } from "@/side-topics/open";
import { useAgentSideTopics } from "@/side-topics/store";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import type { WorkspaceRef } from "@/workspace/ref";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { openPreferredWorkspaceTarget } from "@/workspace-tabs/open-beside";
import { openComposerChanges } from "@/workspace-tabs/open-supporting-view";

/**
 * The pane's ambient context — workspace changes, subagents, and tasks — as a row of pills above
 * the composer.
 *
 * The row shares the composer's keyboard transform and owns the space between itself and the
 * transcript. Each pill owns its action while tab placement stays behind the workspace boundary.
 */
export const AgentTracks = memo(function AgentTracks({
  agentId,
  parentAgentId,
  trailing,
}: {
  agentId: string;
  parentAgentId: string | null;
  /** Stands at the far end of the row. */
  trailing?: ReactNode;
}): ReactElement | null {
  const { workspace, tabId } = usePaneContext();
  const { serverId, workspaceId } = workspace;
  const trackTargetKey = `${serverId}:${workspaceId}:${agentId}`;

  // Single owner for provider subagent discovery across both empty and populated track states.
  useRefreshProviderSubagents({ serverId, parentAgentId: agentId });

  const hasAgentSessionTracks = useSessionStore((state) => {
    const session = state.sessions[serverId];
    if ((session?.agentTasks.get(agentId)?.length ?? 0) > 0) return true;
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    return (
      (agent?.backgroundWork?.count ?? 0) > 0 ||
      (agent?.openQuestions?.length ?? 0) > 0 ||
      (agent?.ownerTodos?.length ?? 0) > 0
    );
  });
  const hasSubagents = useHasSubagentsForParent({ serverId, parentAgentId: agentId });
  const hasDiffStat = useWorkspaceHasDiffStat(serverId, workspaceId);
  const hasHeartbeats = useHasAgentHeartbeats(serverId, agentId);
  const hasPluginPillItems = useHasPluginComposerPillItems(serverId);
  const hasPluginButtons = useHasPluginComposerPills(serverId, workspaceId, agentId);
  const hasFailedCards = useHasFailedComposerCards(serverId, agentId);
  const hasSideTopics = useAgentSideTopics(serverId, agentId).length > 0;
  const hasAnyTrack =
    Boolean(trailing) ||
    hasFailedCards ||
    hasSideTopics ||
    parentAgentId !== null ||
    hasAgentSessionTracks ||
    hasSubagents ||
    hasDiffStat ||
    hasHeartbeats ||
    hasPluginPillItems ||
    hasPluginButtons;

  // Keep tracks mounted for the current target once activated so transient error states
  // (e.g. a failed background-work stop dismissal) stay visible if the summary count drops to 0.
  const [latchedTargetKey, setLatchedTargetKey] = useState<string | null>(null);
  const showTracks = hasAnyTrack || latchedTargetKey === trackTargetKey;

  useEffect(() => {
    if (hasAnyTrack && latchedTargetKey !== trackTargetKey) {
      setLatchedTargetKey(trackTargetKey);
    }
  }, [hasAnyTrack, latchedTargetKey, trackTargetKey]);

  if (!showTracks) {
    return (
      <QueuedTracksLatch
        serverId={serverId}
        agentId={agentId}
        targetKey={trackTargetKey}
        onQueued={setLatchedTargetKey}
      />
    );
  }

  return (
    <AgentTracksContent
      agentId={agentId}
      parentAgentId={parentAgentId}
      workspace={workspace}
      tabId={tabId}
      trackTargetKey={trackTargetKey}
      trailing={trailing}
    />
  );
});

/**
 * Follows the chat's queue while no track is up: its pill reads the queue itself, so without this
 * nothing would load the queue and a message waiting there would stay out of sight. It opens the
 * tracks before the first paint.
 */
function QueuedTracksLatch(props: QueuedTracksLatchProps): ReactElement | null {
  const isAvailable = useHostFeatureAvailability(props.serverId, "agentMessageQueue") !== false;
  return isAvailable ? <AvailableQueuedTracksLatch {...props} /> : null;
}

interface QueuedTracksLatchProps {
  serverId: string;
  agentId: string;
  targetKey: string;
  onQueued: (targetKey: string) => void;
}

function AvailableQueuedTracksLatch({
  serverId,
  agentId,
  targetKey,
  onQueued,
}: QueuedTracksLatchProps): null {
  const { queue } = useAgentQueue(serverId, agentId);
  const hasQueue = queue.items.length > 0 || queue.status === "error";
  useLayoutEffect(() => {
    if (hasQueue) onQueued(targetKey);
  }, [hasQueue, onQueued, targetKey]);
  return null;
}

const AgentTracksContent = memo(function AgentTracksContent({
  agentId,
  parentAgentId,
  workspace,
  tabId,
  trackTargetKey,
  trailing,
}: {
  agentId: string;
  parentAgentId: string | null;
  workspace: WorkspaceRef;
  tabId: string;
  trackTargetKey: string;
  trailing: ReactNode;
}): ReactElement {
  const { serverId, workspaceId } = workspace;
  const subagentRows = useSubagentsForParent(
    { serverId, parentAgentId: agentId },
    { refresh: false },
  );
  const tasks = useSessionStore((state): TodoEntry[] | undefined =>
    state.sessions[serverId]?.agentTasks.get(agentId),
  );
  const archiveFinishedSubagents = useArchiveFinishedSubagents({
    serverId,
    parentAgentId: agentId,
    rows: subagentRows,
  });
  const { archiveFinished } = archiveFinishedSubagents;
  const handleArchiveFinished = useCallback(() => {
    void (async () => {
      if (await confirmArchive({ subject: "finishedSubagents" })) {
        await archiveFinished();
      }
    })();
  }, [archiveFinished]);
  const backgroundWorkFields = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
      const summary = agent?.backgroundWork;
      return {
        count: summary?.count ?? 0,
        runningCount: summary?.runningCount,
        nextRunAt: summary?.nextRunAt,
        heartbeatCount: summary?.heartbeatCount,
        waitingOnItemId: summary?.waitingOn?.itemId,
        waitingOnTitle: summary?.waitingOn?.title,
        // A string, so a new array with the same jobs does not re-render the track.
        scriptJobsKey: summary?.scriptJobs ? JSON.stringify(summary.scriptJobs) : undefined,
      };
    }),
  );
  const backgroundWork = useMemo(() => {
    const { waitingOnItemId, waitingOnTitle, scriptJobsKey, ...rest } = backgroundWorkFields;
    const summary: AgentBackgroundWorkSummary = scriptJobsKey
      ? { ...rest, scriptJobs: JSON.parse(scriptJobsKey) }
      : rest;
    if (waitingOnItemId === undefined) return summary;
    return { ...summary, waitingOn: { itemId: waitingOnItemId, title: waitingOnTitle ?? "" } };
  }, [backgroundWorkFields]);
  // "3 of 7 steps" while the agent works through its own to-do list (docs/script-jobs.md).
  const todoProgress = useSessionStore(
    useShallow((state) => {
      const agent = state.sessions[serverId]?.agents.get(agentId);
      return {
        completed: agent?.status === "running" ? agent.todoProgress?.completed : undefined,
        total: agent?.status === "running" ? agent.todoProgress?.total : undefined,
      };
    }),
  );
  const steps =
    todoProgress.completed !== undefined && todoProgress.total !== undefined
      ? formatTodoSteps({ completed: todoProgress.completed, total: todoProgress.total })
      : undefined;
  // The same turn state the tab reads, so a follow-up being sent turns both marks to running.
  const backgroundWorkBucket = useSessionStore((state) => {
    const session = state.sessions[serverId];
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    const turnRunning =
      selectAgentTurnPresentation(session, agentId).isActive ||
      isAgentTurnRunning({ status: agent?.status });
    if (turnRunning) return "running";
    return agent && isAgentBusy(agent) ? "waiting" : null;
  });
  const backgroundModel = useMemo(
    () => createHostBackgroundWorkModel(serverId, agentId),
    [serverId, agentId],
  );
  const isCompact = useIsCompactFormFactor();
  const openInSidePane = useSettings((settings) => settings.openInSidePane);
  const canDetachSubagents = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.agentDetach === true,
  );
  const archiveSubagent = useArchiveSubagent();
  const archiveProviderSubagent = useArchiveProviderSubagent(serverId);
  const detachSubagent = useDetachSubagent();
  const openSubagentTarget = useCallback(
    (target: WorkspaceTabTarget) => {
      openPreferredWorkspaceTarget({
        workspaceKey: workspace.key,
        target,
        source: "subagents",
        preferences: openInSidePane,
        parentTabId: tabId,
      });
    },
    [openInSidePane, tabId, workspace.key],
  );
  const handleOpenSubagent = useCallback(
    ({ serverId: targetServerId, agentId: subagentId }: AgentAddress) => {
      const session = useSessionStore.getState().sessions[targetServerId];
      const agent = session?.agents.get(subagentId) ?? session?.agentDetails.get(subagentId);
      // A subagent in another workspace lives in that workspace's tabs.
      if (
        isInOtherWorkspace({
          serverId,
          workspaceId,
          rowServerId: targetServerId,
          rowWorkspaceId: agent?.workspaceId,
        })
      ) {
        navigateToAgent({ serverId: targetServerId, agentId: subagentId });
        return;
      }
      openSubagentTarget({ kind: "agent", agentId: subagentId });
    },
    [openSubagentTarget, serverId, workspaceId],
  );
  const handleOpenProviderSubagent = useCallback(
    (ownerAgentId: string, subagentId: string) => {
      openSubagentTarget({
        kind: "provider_subagent",
        parentAgentId: ownerAgentId,
        subagentId,
      });
    },
    [openSubagentTarget],
  );
  const sheetTabFor = useSubagentSheetTab(workspace.key, tabId);
  const trackViewportRef = useRef<View | null>(null);
  const handleOpenChanges = useCallback(() => {
    openComposerChanges({
      isCompact,
      workspaceKey: workspace.key,
      preferences: openInSidePane,
    });
  }, [isCompact, openInSidePane, workspace.key]);
  const handleOpenSideTopics = useCallback(() => {
    void openSideTopics({ serverId, workspaceId, agentId, parentTabId: tabId });
  }, [agentId, serverId, tabId, workspaceId]);

  return (
    <ComposerTrackBar trackViewportRef={trackViewportRef} trailing={trailing}>
      {/* Track instances stay mounted across agent switches; each pill resets its own panel on
          targetKey. The pills keyed here hold more of one chat than their panel, so a switch
          starts them anew. */}
      {/* In a subagent's chat the way back stands first, so he sees whose chat this is. Then his
          own queue: behind the others a waiting message is scrolled out of sight. Then by who has
          to act: what waits for him, what runs by itself, then the rest. */}
      {parentAgentId ? <ParentAgentPill serverId={serverId} parentAgentId={parentAgentId} /> : null}
      <ComposerQueuePill
        key={`queue:${trackTargetKey}`}
        serverId={serverId}
        agentId={agentId}
        holds="messages"
      />
      <SideTopicsChip serverId={serverId} agentId={agentId} onPress={handleOpenSideTopics}>
        <OpenQuestionsTrack
          key={`questions:${trackTargetKey}`}
          serverId={serverId}
          agentId={agentId}
        />
        <WaitingCommandsTrack
          key={`commands:${trackTargetKey}`}
          serverId={serverId}
          workspaceId={workspaceId}
          agentId={agentId}
        />
        <PluginComposerPillItems
          serverId={serverId}
          workspaceId={workspaceId}
          agentId={agentId}
          holds="asks"
          fallbackAnchorRef={trackViewportRef}
        />
        <FailedComposerCardsPill
          key={`failed-cards:${trackTargetKey}`}
          serverId={serverId}
          agentId={agentId}
        />
        <BackgroundWorkTrack
          targetKey={trackTargetKey}
          model={backgroundModel}
          summary={backgroundWork}
          bucket={backgroundWorkBucket}
          steps={steps}
        />
        <AgentTaskList targetKey={trackTargetKey} tasks={tasks} />
        <SubagentsTrack
          targetKey={trackTargetKey}
          serverId={serverId}
          workspaceId={workspaceId}
          rows={subagentRows}
          onOpenSubagent={handleOpenSubagent}
          onOpenProviderSubagent={handleOpenProviderSubagent}
          sheetTabFor={sheetTabFor}
          onArchiveSubagent={archiveSubagent}
          onArchiveProviderSubagent={archiveProviderSubagent}
          onArchiveFinished={handleArchiveFinished}
          archiveFinishedStatus={archiveFinishedSubagents.status}
          onDetachSubagent={canDetachSubagents ? detachSubagent : undefined}
        />
      </SideTopicsChip>
      <PluginComposerPillItems
        serverId={serverId}
        workspaceId={workspaceId}
        agentId={agentId}
        holds="rest"
        fallbackAnchorRef={trackViewportRef}
      />
      <PluginComposerPills
        serverId={serverId}
        workspaceId={workspaceId}
        agentId={agentId}
        compact={isCompact}
      />
      <AgentHeartbeatsTrack serverId={serverId} agentId={agentId} />
      <WorkspaceDiffStatPill
        serverId={serverId}
        workspaceId={workspaceId}
        onPress={handleOpenChanges}
      />
      <ComposerQueuePill
        key={`notes:${trackTargetKey}`}
        serverId={serverId}
        agentId={agentId}
        holds="notes"
      />
    </ComposerTrackBar>
  );
});
