import equal from "fast-deep-equal";
import { isMainAgentLabels, isUnseenAgentLabels } from "@getpaseo/protocol/agent-labels";
import {
  deriveAgentStateBucket,
  getWorkspaceStateBucketPriority,
  isAgentWaitingOnlyOnCommands,
  type AgentStateBucketInput,
} from "@getpaseo/protocol/agent-state-bucket";
import {
  countWaitingCommandTodos,
  waitingCommandTodos,
} from "@getpaseo/protocol/owner-todo-commands";
import { countUnheldQuestions, isQuestionHeld } from "@getpaseo/protocol/question-hold";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import { isWorkspaceRootAgent } from "@/subagents/policies";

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
  /** With needs_input: every chat here that asks only wants commands run. */
  commandsOnly?: boolean;
}

export function workspaceAgentStatus(agent: Pick<Agent, "status" | "turn">): Agent["status"] {
  if (agent.turn.phase !== "idle") return "running";
  return agent.status === "running" ? "idle" : agent.status;
}

/**
 * One chat's state by the rule the host uses for the workspace (`applyAgentBucketContributions` in
 * the daemon's workspace-directory.ts). Leave nothing out: a reason to ask that is missing here is
 * a question the row hides until the host speaks.
 */
export function toAgentStateBucketInput(
  agent: Pick<
    Agent,
    | "status"
    | "turn"
    | "pendingPermissions"
    | "requiresAttention"
    | "attentionReason"
    | "awaitingAnswer"
    | "openQuestions"
    | "ownerTodos"
    | "backgroundWork"
    | "waitingOn"
    | "pausedBy"
  >,
  /** The host has `features.ownerTodoCommands`; without it command to-dos never wait. */
  commandsWait: boolean,
): AgentStateBucketInput {
  return {
    status: workspaceAgentStatus(agent),
    pendingPermissionCount: agent.pendingPermissions.length,
    requiresAttention: agent.requiresAttention,
    attentionReason: agent.attentionReason,
    awaitingAnswer: agent.awaitingAnswer,
    openQuestionCount: countUnheldQuestions(agent.openQuestions),
    waitingCommandCount: commandsWait ? countWaitingCommandTodos(agent.ownerTodos) : 0,
    backgroundWork: agent.backgroundWork,
    waitingOn: agent.waitingOn,
    onHold: Boolean(agent.pausedBy),
  };
}

/** When each question and command that waits on you was asked, the oldest first. */
export function openAskTimes(agent: Agent): string[] {
  const questions = (agent.openQuestions ?? []).filter((question) => !isQuestionHeld(question));
  return [
    ...questions.map((question) => question.askedAt),
    ...waitingCommandTodos(agent.ownerTodos).map((todo) => todo.listedAt),
  ].sort();
}

/** Since when the agent is in its state; a read chat waits since its newest open ask, as on the host. */
export function stateEnteredAt(agent: Agent, status: WorkspaceDescriptor["status"]): Date {
  if (agent.attentionTimestamp) return agent.attentionTimestamp;
  const lastAsked = status === "needs_input" ? openAskTimes(agent).at(-1) : undefined;
  return lastAsked ? new Date(lastAsked) : agent.updatedAt;
}

/** A visible root agent of its workspace: the agents whose state the workspace row shows. */
export function isWorkspaceActivityRoot(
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
    Boolean(left.commandsOnly) === Boolean(right.commandsOnly) &&
    left.hasUnseenAgent === right.hasUnseenAgent
  );
}

// oxlint-disable-next-line complexity
export function buildWorkspaceAgentActivityIndex(
  agents: ReadonlyMap<string, Agent>,
  previous?: ReadonlyMap<string, WorkspaceAgentActivity>,
  options?: { commandsWait?: boolean },
): Map<string, WorkspaceAgentActivity> {
  const activityByWorkspaceId = new Map<string, WorkspaceAgentActivity>();
  const nextRunAtByWorkspaceId = new Map<string, string>();
  const unseenWorkspaceIds = new Set<string>();
  const pausedWorkspaceIds = new Set<string>();
  const onHoldWorkspaceIds = new Set<string>();
  const asksMoreThanCommands = new Set<string>();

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
    const input = toAgentStateBucketInput(agent, options?.commandsWait === true);
    const status = deriveAgentStateBucket(input);
    if (status === "needs_input" && !isAgentWaitingOnlyOnCommands(input)) {
      asksMoreThanCommands.add(agent.workspaceId);
    }
    const enteredAt = stateEnteredAt(agent, status);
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
    if (activity.status === "needs_input" && !asksMoreThanCommands.has(workspaceId)) {
      activity.commandsOnly = true;
    }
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

function chatAsks(agent: Agent, commandsWait: boolean): boolean {
  if (agent.archivedAt || agent.background) return false;
  return deriveAgentStateBucket(toAgentStateBucketInput(agent, commandsWait)) === "needs_input";
}

/**
 * Notes which of the chats a row's `needs_input` names have been answered since, so the row need
 * not wait for the host's next word (`hostStillAsks`). It goes by the chats the host names, not by
 * the ones this client would count for the row: the two can differ, for a subagent whose parent is
 * gone. A chat counts as answered only when this client saw it ask and then stop.
 */
export function markAnsweredAsks(
  workspaces: Map<string, WorkspaceDescriptor>,
  before: ReadonlyMap<string, Agent>,
  after: ReadonlyMap<string, Agent>,
  commandsWait: boolean,
): Map<string, WorkspaceDescriptor> {
  let next = workspaces;
  for (const [agentId, is] of after) {
    const was = before.get(agentId);
    if (was === is || !is.workspaceId) continue;
    const asks = chatAsks(is, commandsWait);
    // One that comes back asking after it left the list asks again; one that comes back quiet was
    // not seen answered.
    if (asks === (was !== undefined && chatAsks(was, commandsWait))) continue;
    const workspace = next.get(is.workspaceId);
    if (!workspace?.askedBy?.agentIds.includes(agentId)) continue;
    const others = (workspace.answeredAgentIds ?? []).filter((id) => id !== agentId);
    if (next === workspaces) next = new Map(workspaces);
    next.set(is.workspaceId, {
      ...workspace,
      answeredAgentIds: asks ? others : [...others, agentId],
    });
  }
  return next;
}

/** Whether the host names this chat as one that asks, and it has not been answered here since. */
export function hostNamesAsker(
  workspace: Pick<WorkspaceDescriptor, "status" | "askedBy" | "answeredAgentIds"> | undefined,
  agentId: string,
): boolean {
  return (
    workspace?.status === "needs_input" &&
    workspace.askedBy?.agentIds.includes(agentId) === true &&
    !workspace.answeredAgentIds?.includes(agentId)
  );
}

/** Whether the host's `needs_input` still holds: something it names has not been answered here. */
export function hostStillAsks(
  workspace: Pick<WorkspaceDescriptor, "status" | "askedBy" | "answeredAgentIds">,
): boolean {
  if (workspace.status !== "needs_input") return false;
  const { askedBy } = workspace;
  if (!askedBy || askedBy.terminal || askedBy.agentIds.length === 0) return true;
  return askedBy.agentIds.some((agentId) => hostNamesAsker(workspace, agentId));
}

/**
 * Descriptors are written again without news about who asks: a script starts, a project is renamed.
 * What this client saw answered stays answered until the host's word about it changes.
 */
export function keepAnsweredAsks(
  incoming: WorkspaceDescriptor,
  existing: WorkspaceDescriptor | undefined,
): WorkspaceDescriptor {
  if (!existing?.answeredAgentIds || incoming.answeredAgentIds) return incoming;
  const sameWord =
    incoming.status === existing.status &&
    incoming.statusEnteredAt?.getTime() === existing.statusEnteredAt?.getTime() &&
    equal(incoming.askedBy, existing.askedBy);
  return sameWord ? { ...incoming, answeredAgentIds: existing.answeredAgentIds } : incoming;
}

export function keepAllAnsweredAsks(
  incoming: Map<string, WorkspaceDescriptor>,
  existing: ReadonlyMap<string, WorkspaceDescriptor>,
): Map<string, WorkspaceDescriptor> {
  let next = incoming;
  for (const [key, workspace] of incoming) {
    const kept = keepAnsweredAsks(workspace, existing.get(key));
    if (kept === workspace) continue;
    if (next === incoming) next = new Map(incoming);
    next.set(key, kept);
  }
  return next;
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
