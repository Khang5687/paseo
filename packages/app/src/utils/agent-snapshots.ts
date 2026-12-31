import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { getParentAddressFromLabels } from "@getpaseo/protocol/agent-labels";
import {
  TURN_LIVENESS_IDLE,
  type ActiveTurnIdentity,
  type TurnLiveness,
} from "@/timeline/turn-liveness";
import type { Agent } from "@/stores/session-store";

function normalizeActiveTurn(
  snapshot: AgentSnapshotPayload,
  lastUserMessageAt: Date | null,
): ActiveTurnIdentity | null {
  if (snapshot.activeTurn === null) return null;
  if (snapshot.activeTurn) {
    return {
      turnId: snapshot.activeTurn.turnId,
      startedAt: snapshot.activeTurn.startedAt ? new Date(snapshot.activeTurn.startedAt) : null,
    };
  }
  return snapshot.status === "running" ? { turnId: null, startedAt: lastUserMessageAt } : null;
}

function normalizeTurn(
  snapshot: AgentSnapshotPayload,
  lastUserMessageAt: Date | null,
): TurnLiveness {
  const activeTurn = normalizeActiveTurn(snapshot, lastUserMessageAt);
  if (activeTurn) {
    return { phase: "open", ...activeTurn, cancellationRequestId: null };
  }
  if (snapshot.nextTurnPending) {
    return { phase: "pending_next", cancellationRequestId: null };
  }
  return TURN_LIVENESS_IDLE;
}

function projectActiveTurn(
  agent: Agent,
): Pick<AgentSnapshotPayload, "activeTurn" | "nextTurnPending"> {
  if (agent.turn.phase === "idle") return { activeTurn: null };
  if (agent.turn.phase === "pending_next") return { activeTurn: null, nextTurnPending: true };
  if (agent.turn.turnId === null) return {};
  return {
    activeTurn: {
      turnId: agent.turn.turnId,
      startedAt: agent.turn.startedAt?.toISOString() ?? null,
    },
  };
}

export function derivePendingPermissionKey(
  agentId: string,
  request: AgentPermissionRequest,
): string {
  const fallbackId =
    request.id ||
    (typeof request.metadata?.id === "string" ? request.metadata.id : undefined) ||
    request.name ||
    request.title ||
    `${request.kind}:${JSON.stringify(request.input ?? request.metadata ?? {})}`;

  return `${agentId}:${fallbackId}`;
}

export function projectAgentSnapshot(agent: Agent): AgentSnapshotPayload {
  return {
    id: agent.id,
    provider: agent.provider,
    cwd: agent.cwd,
    ...(agent.workspaceId ? { workspaceId: agent.workspaceId } : {}),
    model: agent.model,
    ...(agent.options ? { options: agent.options } : {}),
    ...(agent.controls ? { controls: agent.controls } : {}),
    thinkingOptionId: agent.thinkingOptionId ?? null,
    createdAt: agent.createdAt.toISOString(),
    updatedAt: agent.updatedAt.toISOString(),
    lastUserMessageAt: agent.lastUserMessageAt?.toISOString() ?? null,
    status: agent.status,
    backgroundWork: agent.backgroundWork,
    waitingOn: agent.waitingOn,
    ...projectActiveTurn(agent),
    capabilities: agent.capabilities,
    currentModeId: agent.currentModeId,
    availableModes: agent.availableModes,
    pendingPermissions: agent.pendingPermissions,
    persistence: agent.persistence,
    ...(agent.runtimeInfo ? { runtimeInfo: agent.runtimeInfo } : {}),
    ...projectUsage(agent),
    ...(agent.lastError ? { lastError: agent.lastError } : {}),
    title: agent.title,
    labels: agent.labels,
    ...(agent.metadata ? { metadata: agent.metadata } : {}),
    requiresAttention: agent.requiresAttention ?? false,
    attentionReason: agent.attentionReason ?? null,
    attentionTimestamp: agent.attentionTimestamp?.toISOString() ?? null,
    awaitingAnswer: agent.awaitingAnswer,
    archivedAt: agent.archivedAt?.toISOString() ?? null,
    ...(agent.pausedAt ? { pausedAt: agent.pausedAt } : {}),
    ...(agent.compactingSince !== undefined ? { compactingSince: agent.compactingSince } : {}),
    ...(agent.pausedBy ? { pausedBy: agent.pausedBy } : {}),
    ...projectHiddenChat(agent),
    ...projectReplyLists(agent),
    ...(agent.background ? { background: true } : {}),
  };
}

/** Hidden from agents, and the drafts hidden chats left for the owner (docs/hidden-chats.md). */
export function projectHiddenChat(
  agent: Agent,
): Pick<AgentSnapshotPayload, "hiddenFromAgents" | "ownerDrafts"> {
  return {
    ...(agent.hiddenFromAgents ? { hiddenFromAgents: true } : {}),
    ...(agent.ownerDrafts?.length ? { ownerDrafts: agent.ownerDrafts } : {}),
  };
}

/** What the daemon reads out of the agent's replies and its to-do list. */
export function projectReplyLists(
  agent: Agent,
): Pick<
  AgentSnapshotPayload,
  "openQuestions" | "elsewhereQuestions" | "ownerTodos" | "runResults" | "runTells" | "todoProgress"
> {
  return {
    ...(agent.openQuestions?.length ? { openQuestions: agent.openQuestions } : {}),
    ...(agent.elsewhereQuestions?.length ? { elsewhereQuestions: agent.elsewhereQuestions } : {}),
    ...(agent.ownerTodos?.length ? { ownerTodos: agent.ownerTodos } : {}),
    ...(agent.runResults?.length ? { runResults: agent.runResults } : {}),
    ...(agent.runTells?.length ? { runTells: agent.runTells } : {}),
    ...(agent.todoProgress ? { todoProgress: agent.todoProgress } : {}),
  };
}

function projectUsage(
  agent: Agent,
): Pick<AgentSnapshotPayload, "usageScopeKey" | "lastUsage" | "sessionMetrics"> {
  return {
    ...(agent.usageScopeKey ? { usageScopeKey: agent.usageScopeKey } : {}),
    ...(agent.lastUsage ? { lastUsage: agent.lastUsage } : {}),
    ...(agent.sessionMetrics ? { sessionMetrics: agent.sessionMetrics } : {}),
  };
}

export function normalizeAgentSnapshot(snapshot: AgentSnapshotPayload, serverId: string) {
  const createdAt = new Date(snapshot.createdAt);
  const updatedAt = new Date(snapshot.updatedAt);
  const lastUserMessageAt = snapshot.lastUserMessageAt
    ? new Date(snapshot.lastUserMessageAt)
    : null;
  const attentionTimestamp = snapshot.attentionTimestamp
    ? new Date(snapshot.attentionTimestamp)
    : null;
  const archivedAt = snapshot.archivedAt ? new Date(snapshot.archivedAt) : null;
  const parent = getParentAddressFromLabels(snapshot.labels, serverId);
  const parentAgentId = parent?.serverId === serverId ? parent.agentId : null;
  // COMPAT(agentTurnIdentity): added in v0.2.6, remove after 2027-01-31 once daemon floor >= v0.2.6.
  // Old daemons expose only status. Normalize that legacy signal once so the rest
  // of the app consumes one activity shape.
  const turn = normalizeTurn(snapshot, lastUserMessageAt);

  return {
    serverId,
    id: snapshot.id,
    provider: snapshot.provider,
    status: snapshot.status,
    backgroundWork: snapshot.backgroundWork,
    waitingOn: snapshot.waitingOn,
    turn,
    createdAt,
    updatedAt,
    lastUserMessageAt,
    lastActivityAt: updatedAt,
    capabilities: snapshot.capabilities,
    currentModeId: snapshot.currentModeId,
    availableModes: snapshot.availableModes ?? [],
    pendingPermissions: snapshot.pendingPermissions ?? [],
    persistence: snapshot.persistence ?? null,
    runtimeInfo: snapshot.runtimeInfo,
    usageScopeKey: snapshot.usageScopeKey,
    lastUsage: snapshot.lastUsage,
    sessionMetrics: snapshot.sessionMetrics,
    lastError: snapshot.lastError ?? null,
    title: snapshot.title ?? null,
    cwd: snapshot.cwd,
    workspaceId: snapshot.workspaceId,
    model: snapshot.model ?? null,
    options: snapshot.options,
    controls: snapshot.controls,
    thinkingOptionId: snapshot.thinkingOptionId ?? null,
    requiresAttention: snapshot.requiresAttention ?? false,
    attentionReason: snapshot.attentionReason ?? null,
    attentionTimestamp,
    awaitingAnswer: snapshot.awaitingAnswer,
    archivedAt,
    background: snapshot.background === true,
    parentAgentId,
    labels: snapshot.labels,
    metadata: snapshot.metadata,
    // COMPAT(openQuestions): absent on daemons before ❓ question tracking.
    openQuestions: snapshot.openQuestions,
    // COMPAT(elsewhereQuestions): fork; absent on older daemons.
    elsewhereQuestions: snapshot.elsewhereQuestions,
    // COMPAT(ownerTodos): fork; absent on daemons without `features.ownerTodos`.
    ownerTodos: snapshot.ownerTodos,
    // COMPAT(runResultChips): fork; absent on daemons without `features.runResultChips`.
    runResults: snapshot.runResults,
    // COMPAT(runTells): fork; absent on daemons without `features.runTells`.
    runTells: snapshot.runTells,
    // COMPAT(todoProgress): fork; absent on upstream daemons.
    todoProgress: snapshot.todoProgress,
    // COMPAT(spend): fork; absent on daemons without `features.spend`.
    pausedAt: snapshot.pausedAt,
    // COMPAT(compactingSince): added in v0.23.0, absent on older daemons.
    compactingSince: snapshot.compactingSince,
    // COMPAT(chatHold): fork; absent on daemons without `features.chatHold`.
    pausedBy: snapshot.pausedBy,
    // COMPAT(hiddenChats): fork; absent on daemons without `features.hiddenChats`.
    hiddenFromAgents: snapshot.hiddenFromAgents === true,
    ownerDrafts: snapshot.ownerDrafts,
  };
}
