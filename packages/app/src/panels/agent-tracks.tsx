import type { AgentAddress } from "@getpaseo/protocol/addresses";
import { isAgentBusy, isAgentTurnRunning } from "@getpaseo/protocol/agent-state-bucket";
import {
  Fragment,
  memo,
  useCallback,
  useMemo,
  useRef,
  type ReactElement,
  type ReactNode,
} from "react";
import type { View } from "react-native";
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
import { useIsCompactFormFactor } from "@/constants/layout";
import { usePaneContext } from "@/panels/pane-context";
import { useSettings } from "@/hooks/use-settings";
import { FailedComposerCardsPill, PluginComposerPillItems, PluginComposerPills } from "@/plugins";
import { WaitingCommandsTrack } from "@/needs-you/waiting-commands-track";
import { OpenQuestionsTrack } from "@/questions/questions-track";
import { AgentHeartbeatsTrack } from "@/schedules/agent-heartbeats-track";
import { selectAgentTurnPresentation, useSessionStore } from "@/stores/session-store";
import { useShallow } from "zustand/shallow";
import {
  useArchiveFinishedSubagents,
  useArchiveProviderSubagent,
  useArchiveSubagent,
  useDetachSubagent,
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
import { navigateToAgent } from "@/utils/navigate-to-agent";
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
}): ReactElement {
  const { workspace, tabId } = usePaneContext();
  const { serverId, workspaceId } = workspace;
  const subagentRows = useSubagentsForParent({ serverId, parentAgentId: agentId });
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
      {/* Pills and the panels they open belong to one agent; only the bar is reused. */}
      <Fragment key={`${serverId}:${workspaceId}:${agentId}`}>
        {/* By who has to act: what waits for him, his own queue, what runs by itself, then the rest. */}
        <SideTopicsChip serverId={serverId} agentId={agentId} onPress={handleOpenSideTopics}>
          <OpenQuestionsTrack serverId={serverId} agentId={agentId} />
          <WaitingCommandsTrack serverId={serverId} workspaceId={workspaceId} agentId={agentId} />
          <PluginComposerPillItems
            serverId={serverId}
            workspaceId={workspaceId}
            agentId={agentId}
            holds="asks"
            fallbackAnchorRef={trackViewportRef}
          />
          <FailedComposerCardsPill serverId={serverId} agentId={agentId} />
          <ComposerQueuePill serverId={serverId} agentId={agentId} holds="messages" />
          <BackgroundWorkTrack
            model={backgroundModel}
            summary={backgroundWork}
            bucket={backgroundWorkBucket}
            steps={steps}
          />
          <AgentTaskList tasks={tasks} />
          <SubagentsTrack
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
        {parentAgentId ? (
          <ParentAgentPill serverId={serverId} parentAgentId={parentAgentId} />
        ) : null}
        <WorkspaceDiffStatPill
          serverId={serverId}
          workspaceId={workspaceId}
          onPress={handleOpenChanges}
        />
        <ComposerQueuePill serverId={serverId} agentId={agentId} holds="notes" />
      </Fragment>
    </ComposerTrackBar>
  );
});
