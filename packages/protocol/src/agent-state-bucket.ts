import type { AgentLifecycleStatus } from "./agent-lifecycle.js";
import type { AgentBackgroundWorkSummary, WorkspaceStateBucket } from "./messages.js";

export type { WorkspaceStateBucket };
export type AgentAttentionReason = "finished" | "error" | "permission" | null | undefined;

export interface AgentStateBucketInput {
  status: AgentLifecycleStatus;
  pendingPermissionCount?: number;
  requiresAttention?: boolean;
  attentionReason?: AgentAttentionReason;
  /**
   * The unread finished reply asks the user a question. Ranks the agent with pending permissions,
   * because either way the agent stopped until the user answers.
   */
  awaitingAnswer?: boolean;
  backgroundWork?: AgentBackgroundWorkSummary | null;
  /**
   * Questions from the agent's replies that the user has not answered, leaving out the ones the
   * agent put on hold (`countUnheldQuestions`). Unlike `awaitingAnswer` they outlive reading the
   * chat, so a settled agent stays waiting on the user until answered.
   */
  openQuestionCount?: number;
  /**
   * The owner's to-dos that name a C-number command (`countWaitingCommandTodos`). They wait on
   * the user like open questions until a Run ends with exit 0 or the user ticks them off.
   */
  waitingCommandCount?: number;
  waitingOn?: number | null;
  /**
   * The chat is on hold (`pausedBy`, docs/pause.md). It asks the user for nothing until it is
   * resumed, so only what it is doing counts.
   */
  onHold?: boolean;
}

interface AgentActivityInput {
  status: AgentLifecycleStatus | null | undefined;
  backgroundWork?: AgentBackgroundWorkSummary | null;
  waitingOn?: number | null;
}

/** A turn is running. Background work alone does not make this true. */
export function isAgentTurnRunning(input: Pick<AgentActivityInput, "status">): boolean {
  return input.status === "running";
}

/** The background work that counts toward waiting: running items, or all of them when not split. */
export function countedBackgroundWork(backgroundWork?: AgentBackgroundWorkSummary | null): number {
  return backgroundWork?.runningCount ?? backgroundWork?.count ?? 0;
}

/**
 * What the agent is waiting on. The daemon sends the number; a daemon that predates it sends only
 * background work, so that is the fallback.
 */
export function getAgentWaitingOn(
  input: Pick<AgentActivityInput, "backgroundWork" | "waitingOn">,
): number {
  return input.waitingOn ?? countedBackgroundWork(input.backgroundWork);
}

function isWaitingOnAnything(input: Pick<AgentActivityInput, "backgroundWork" | "waitingOn">) {
  return getAgentWaitingOn(input) > 0;
}

/** Running a turn, or waiting on something it started after the turn ended. */
export function isAgentBusy(input: AgentActivityInput): boolean {
  return isAgentTurnRunning(input) || isWaitingOnAnything(input);
}

/**
 * @deprecated COMPAT(isAgentRunning): added in v0.21.0, remove after 2027-06-06.
 * Published in 0.20.x, so outside importers still resolve it. It means a running turn or counted
 * background work; use `isAgentTurnRunning` or `isAgentBusy` instead.
 */
export function isAgentRunning(
  input: Pick<AgentActivityInput, "status" | "backgroundWork">,
): boolean {
  return isAgentTurnRunning(input) || countedBackgroundWork(input.backgroundWork) > 0;
}

const WORKSPACE_STATE_BUCKET_PRIORITY = {
  needs_input: 0,
  failed: 1,
  running: 2,
  waiting: 3,
  attention: 4,
  done: 5,
} as const satisfies Record<WorkspaceStateBucket, number>;

// An error is a notification like a finish: once the user has seen it, the agent stops showing as
// failed even though its lifecycle stays "error" until the next turn starts.
function hasUnreadError(input: AgentStateBucketInput): boolean {
  return input.requiresAttention === true && input.attentionReason === "error";
}

export function deriveAgentStateBucket(input: AgentStateBucketInput): WorkspaceStateBucket {
  if (input.onHold) {
    if (isAgentTurnRunning(input)) return "running";
    return isWaitingOnAnything(input) ? "waiting" : "done";
  }
  if ((input.pendingPermissionCount ?? 0) > 0 || input.attentionReason === "permission") {
    return "needs_input";
  }
  if (hasUnreadError(input)) {
    return "failed";
  }
  // A turn in progress is working, even with questions open: the agent may be reading the answers.
  if (isAgentTurnRunning(input)) {
    return "running";
  }
  // A finished turn that asks the user waits on the user, even while it waits on other work.
  if (input.requiresAttention && input.awaitingAnswer) {
    return "needs_input";
  }
  if ((input.openQuestionCount ?? 0) > 0 || (input.waitingCommandCount ?? 0) > 0) {
    return "needs_input";
  }
  if (isWaitingOnAnything(input)) {
    return "waiting";
  }
  if (input.requiresAttention) {
    return "attention";
  }
  return "done";
}

/**
 * The agent waits on the user (`needs_input`) only because of C-number command to-dos: no
 * permission, unread question or open question. Its dot takes the command colour instead of the
 * asks-you one; it still counts as waiting on the user everywhere else.
 */
export function isAgentWaitingOnlyOnCommands(input: AgentStateBucketInput): boolean {
  if (deriveAgentStateBucket(input) !== "needs_input") return false;
  return (
    (input.pendingPermissionCount ?? 0) === 0 &&
    input.attentionReason !== "permission" &&
    !(input.requiresAttention && input.awaitingAnswer) &&
    (input.openQuestionCount ?? 0) === 0
  );
}

export function getWorkspaceStateBucketPriority(bucket: WorkspaceStateBucket): number {
  return WORKSPACE_STATE_BUCKET_PRIORITY[bucket];
}

export function getAgentStatusPriority(input: AgentStateBucketInput): number {
  if (
    !input.onHold &&
    ((input.pendingPermissionCount ?? 0) > 0 || input.attentionReason === "permission")
  ) {
    return 0;
  }
  if (!input.onHold && hasUnreadError(input)) {
    return 1;
  }
  // Lists keep every busy agent together; running versus waiting is a display distinction.
  if (isAgentBusy(input)) {
    return 2;
  }
  if (input.status === "initializing") {
    return 3;
  }
  return 4;
}
