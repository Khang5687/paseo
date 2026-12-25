import { isMainAgentLabels, isUnseenAgentLabels } from "@getpaseo/protocol/agent-labels";
import { getWorkspaceStateBucketPriority } from "@getpaseo/protocol/agent-state-bucket";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import { isWorkspaceRootAgent } from "@/subagents/policies";
import { deriveSidebarStateBucket } from "./sidebar-agent-state";

export interface WorkspaceAgentActivity {
  agentId: string;
  status: WorkspaceDescriptor["status"];
  enteredAt: Date | null;
  /** Earliest scheduled run among the workspace's root agents, whichever agent is shown. */
  nextRunAt: string | null;
  /**
   * The job the shown agent's turn waits on: its title, or "" when the provider names none.
   * Null when the agent is not waiting.
   */
  waitingOn: string | null;
  /** "3 of 7 steps" while the shown agent works through its own to-do list; null otherwise. */
  steps?: { completed: number; total: number } | null;
  /** A root agent here is paused after its turn (docs/pause.md): the row says "Paused". */
  paused?: boolean;
  /** The paused one is a main agent on hold with its subagents: the row says "On hold". */
  onHold?: boolean;
  // Whether any root agent here is a new main agent the user has not opened yet. Any root agent,
  // not only the latest, so a second agent starting does not hide the first one's highlight.
  hasUnseenAgent: boolean;
}

export function workspaceAgentStatus(agent: Pick<Agent, "status" | "turn">): Agent["status"] {
  if (agent.turn.phase !== "idle") return "running";
  return agent.status === "running" ? "idle" : agent.status;
}

/** A visible root agent of its workspace: the agents whose state the workspace row shows. */
function isWorkspaceActivityRoot(
  agent: Agent,
  agents: ReadonlyMap<string, Agent>,
): agent is Agent & { workspaceId: string } {
  const parentAgent = agent.parentAgentId ? agents.get(agent.parentAgentId) : undefined;
  return Boolean(
    !agent.archivedAt &&
    !agent.background &&
    agent.workspaceId &&
    isWorkspaceRootAgent(agent, parentAgent),
  );
}

function keepEarliest(
  byWorkspaceId: Map<string, string>,
  workspaceId: string,
  at: string | undefined,
) {
  const earliest = byWorkspaceId.get(workspaceId);
  if (at && (!earliest || Date.parse(at) < Date.parse(earliest))) {
    byWorkspaceId.set(workspaceId, at);
  }
}

/**
 * Only an open turn can be blocked on a provider job; idle background work alone shows the
 * waiting ring. A settled chat whose script job runs waits on that job by name
 * (docs/script-jobs.md).
 */
function waitingOnTitle(agent: Agent, status: WorkspaceDescriptor["status"]): string | null {
  if (agent.turn.phase === "open") return agent.backgroundWork?.waitingOn?.title ?? null;
  if (status !== "running" && status !== "waiting") return null;
  return agent.backgroundWork?.scriptJobs?.find((job) => job.running)?.title ?? null;
}

function todoSteps(agent: Agent): WorkspaceAgentActivity["steps"] {
  if (agent.status !== "running" || !agent.todoProgress) return undefined;
  return { completed: agent.todoProgress.completed, total: agent.todoProgress.total };
}

function sameActivity(left: WorkspaceAgentActivity, right: WorkspaceAgentActivity): boolean {
  return (
    left.agentId === right.agentId &&
    left.status === right.status &&
    left.nextRunAt === right.nextRunAt &&
    left.waitingOn === right.waitingOn &&
    left.steps?.completed === right.steps?.completed &&
    left.steps?.total === right.steps?.total &&
    Boolean(left.paused) === Boolean(right.paused) &&
    Boolean(left.onHold) === Boolean(right.onHold) &&
    left.hasUnseenAgent === right.hasUnseenAgent
  );
}

// oxlint-disable-next-line complexity
export function buildWorkspaceAgentActivityIndex(
  agents: ReadonlyMap<string, Agent>,
  previous?: ReadonlyMap<string, WorkspaceAgentActivity>,
): Map<string, WorkspaceAgentActivity> {
  const activityByWorkspaceId = new Map<string, WorkspaceAgentActivity>();
  const nextRunAtByWorkspaceId = new Map<string, string>();
  const unseenWorkspaceIds = new Set<string>();
  const pausedWorkspaceIds = new Set<string>();
  const onHoldWorkspaceIds = new Set<string>();

  for (const agent of agents.values()) {
    if (!isWorkspaceActivityRoot(agent, agents)) continue;
    // A paused chat runs nothing on time, so its next run would be a promise it breaks.
    if (!agent.pausedAt) {
      keepEarliest(nextRunAtByWorkspaceId, agent.workspaceId, agent.backgroundWork?.nextRunAt);
    }
    if (isUnseenAgentLabels(agent.labels)) {
      unseenWorkspaceIds.add(agent.workspaceId);
    }
    if (agent.pausedAt) pausedWorkspaceIds.add(agent.workspaceId);
    if (agent.pausedBy && isMainAgentLabels(agent.labels)) {
      onHoldWorkspaceIds.add(agent.workspaceId);
    }
    const enteredAt = agent.attentionTimestamp ?? agent.updatedAt;
    const status = deriveSidebarStateBucket({
      status: workspaceAgentStatus(agent),
      backgroundWork: agent.backgroundWork,
      waitingOn: agent.waitingOn,
      pendingPermissionCount: agent.pendingPermissions.length,
      requiresAttention: agent.requiresAttention,
      attentionReason: agent.attentionReason,
      onHold: Boolean(agent.pausedBy),
    });
    const current = activityByWorkspaceId.get(agent.workspaceId);
    if (!outranks(status, enteredAt, current)) {
      continue;
    }
    activityByWorkspaceId.set(agent.workspaceId, {
      agentId: agent.id,
      status,
      enteredAt,
      nextRunAt: null,
      waitingOn: waitingOnTitle(agent, status),
      steps: todoSteps(agent),
      hasUnseenAgent: false,
    });
  }

  for (const [workspaceId, activity] of activityByWorkspaceId) {
    activity.nextRunAt = nextRunAtByWorkspaceId.get(workspaceId) ?? null;
    activity.hasUnseenAgent = unseenWorkspaceIds.has(workspaceId);
    if (pausedWorkspaceIds.has(workspaceId)) activity.paused = true;
    if (onHoldWorkspaceIds.has(workspaceId)) activity.onHold = true;
    const previousActivity = previous?.get(workspaceId);
    if (!previousActivity || previousActivity.status !== activity.status) continue;
    // A working agent bumps `updatedAt` on every usage update, so with two of them in one
    // workspace the latest one alternates. Only an attention event is a new entry time; an
    // `updatedAt` bump keeps the time the workspace entered this status.
    const keepsEnteredAt =
      previousActivity.agentId === activity.agentId ||
      !agents.get(activity.agentId)?.attentionTimestamp;
    if (!keepsEnteredAt) continue;
    if (sameActivity(previousActivity, activity)) {
      activityByWorkspaceId.set(workspaceId, previousActivity);
      continue;
    }
    activityByWorkspaceId.set(workspaceId, {
      ...activity,
      enteredAt: previousActivity.enteredAt,
    });
  }

  if (previous && areWorkspaceAgentActivityIndexesIdentical(previous, activityByWorkspaceId)) {
    return previous instanceof Map ? previous : new Map(previous);
  }
  return activityByWorkspaceId;
}

function outranks(
  status: WorkspaceAgentActivity["status"],
  enteredAt: Date,
  current: WorkspaceAgentActivity | undefined,
): boolean {
  if (!current) return true;
  const priorityDifference =
    getWorkspaceStateBucketPriority(status) - getWorkspaceStateBucketPriority(current.status);
  return (
    priorityDifference < 0 ||
    (priorityDifference === 0 && (!current.enteredAt || enteredAt > current.enteredAt))
  );
}

function areWorkspaceAgentActivityIndexesIdentical(
  previous: ReadonlyMap<string, WorkspaceAgentActivity>,
  next: ReadonlyMap<string, WorkspaceAgentActivity>,
): boolean {
  if (previous.size !== next.size) {
    return false;
  }
  for (const [workspaceId, activity] of next) {
    if (previous.get(workspaceId) !== activity) {
      return false;
    }
  }
  return true;
}
