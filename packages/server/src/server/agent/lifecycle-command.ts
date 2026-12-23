import type { Logger } from "pino";
import { getParentAgentIdFromLabels } from "@getpaseo/protocol/agent-labels";

import {
  AgentRunCancellationError,
  type AgentRunCancellationResult,
  type ManagedAgent,
} from "./agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "./agent-storage.js";
import type { AgentProvider, AgentProviderNotice } from "./agent-sdk-types.js";
import { unarchiveAgentState, type AgentUnarchiveController } from "./agent-prompt.js";
import { AgentNotFoundError } from "./agent-loading.js";
import type { PersistedWorkspaceRecord } from "../workspace-registry.js";

export type LifecycleAgentSnapshot = Pick<ManagedAgent, "id" | "cwd" | "lifecycle" | "internal">;

export interface LifecycleAgentManager {
  getAgent(agentId: string): LifecycleAgentSnapshot | null;
  hasInFlightRun(agentId: string): boolean;
  cancelAgentRun(agentId: string): Promise<AgentRunCancellationResult>;
  archiveAgentForClient(
    agentId: string,
    options?: { actorAgentId?: string },
  ): Promise<{ archivedAt: string }>;
  closeAgent(agentId: string): Promise<void>;
  setLabels(agentId: string, labels: Record<string, string>): Promise<void>;
  detachAgent(agentId: string): Promise<{
    record: StoredAgentRecord;
    live: boolean;
    previousParentAgentId: string | null;
  }>;
  notifyAgentState(agentId: string): void;
  setAgentMode(
    agentId: string,
    modeId: string,
    options?: { expectedProvider?: AgentProvider },
  ): Promise<AgentProviderNotice | null>;
  updateAgentMetadata(
    agentId: string,
    updates: {
      title?: string;
      labels?: Record<string, string>;
    },
  ): Promise<void>;
}

export interface LifecycleAgentStorage {
  get(agentId: string): Promise<StoredAgentRecord | null>;
  upsert(record: StoredAgentRecord): Promise<void>;
}

export interface AgentLifecycleCommandDependencies {
  agentManager: LifecycleAgentManager;
  agentStorage: LifecycleAgentStorage;
  logger: Logger;
}

export async function cancelAgentRunCommand(
  dependencies: AgentLifecycleCommandDependencies,
  agentId: string,
): Promise<{ cancelled: boolean }> {
  const { agentManager, agentStorage, logger } = dependencies;
  const agent = agentManager.getAgent(agentId);
  if (!agent) {
    const record = await agentStorage.get(agentId);
    if (!record) {
      logger.trace({ agentId }, "cancelAgentRunCommand: agent not found");
      throw new Error(`Agent ${agentId} not found`);
    }
    return { cancelled: false };
  }

  const hasInFlightRun = agentManager.hasInFlightRun(agentId);
  if (!hasInFlightRun) {
    logger.trace(
      { agentId, lifecycle: agent.lifecycle, hasInFlightRun },
      "cancelAgentRunCommand: skipping because agent is not running",
    );
    return { cancelled: false };
  }

  logger.debug(
    { agentId, lifecycle: agent.lifecycle, hasInFlightRun },
    "cancelAgentRunCommand: interrupting",
  );
  const startedAt = Date.now();
  const cancellation = await agentManager.cancelAgentRun(agentId);
  logger.debug(
    { agentId, cancellation: cancellation.status, durationMs: Date.now() - startedAt },
    "cancelAgentRunCommand: cancelAgentRun completed",
  );

  if (cancellation.status === "refused") {
    logger.warn(
      { agentId },
      "cancelAgentRunCommand: reported running but no active run was cancelled",
    );
    throw new AgentRunCancellationError(agentId, "stop");
  }

  return { cancelled: cancellation.status === "settled" };
}

export interface ArchiveAgentResult {
  agentId: string;
  archivedAt: string;
  /** Null for an internal agent, which is closed and leaves no record behind. */
  record: StoredAgentRecord | null;
}

export async function archiveAgentCommand(
  dependencies: AgentLifecycleCommandDependencies,
  agentId: string,
  options?: { actorAgentId?: string },
): Promise<ArchiveAgentResult> {
  const { archivedAt } = options?.actorAgentId
    ? await dependencies.agentManager.archiveAgentForClient(agentId, {
        actorAgentId: options.actorAgentId,
      })
    : await dependencies.agentManager.archiveAgentForClient(agentId);
  const record = await dependencies.agentStorage.get(agentId);
  return { agentId, archivedAt, record };
}

export interface UnarchiveAgentDependencies {
  agentManager: AgentUnarchiveController;
  agentStorage: Pick<AgentStorage, "get" | "listAll">;
  getWorkspace(workspaceId: string): Promise<PersistedWorkspaceRecord | null>;
  /** Clears the workspace's archivedAt and publishes the restored workspace to clients. */
  restoreWorkspace(workspace: PersistedWorkspaceRecord): Promise<void>;
  isDirectory(path: string): Promise<boolean>;
}

export interface UnarchiveAgentResult {
  agentId: string;
  /** False when the agent was already active; the call was then a no-op. */
  wasArchived: boolean;
  workspaceId: string | null;
  workspaceRestored: boolean;
  warning: string | null;
}

/**
 * The subagents that one archive took along with `parent`, parents before their children. The
 * cascade stamps each with the parent's own `archivedAt`, so one archived on its own keeps a
 * different time and stays archived.
 */
function selectSubagentsArchivedWith(
  parent: StoredAgentRecord,
  records: readonly StoredAgentRecord[],
): StoredAgentRecord[] {
  const byParent = new Map<string, StoredAgentRecord[]>();
  for (const record of records) {
    if (record.internal || !record.archivedAt || record.archivedAt !== parent.archivedAt) continue;
    const parentId = getParentAgentIdFromLabels(record.labels);
    if (!parentId) continue;
    const siblings = byParent.get(parentId);
    if (siblings) siblings.push(record);
    else byParent.set(parentId, [record]);
  }

  const selected: StoredAgentRecord[] = [];
  const seen = new Set([parent.id]);
  const queue = [parent.id];
  for (const parentId of queue) {
    for (const child of byParent.get(parentId) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      selected.push(child);
      queue.push(child.id);
    }
  }
  return selected;
}

/** Restores each subagent on its own, so one the provider refuses does not hold back the rest. */
async function unarchiveSubagentsArchivedWith(
  dependencies: UnarchiveAgentDependencies,
  parent: StoredAgentRecord,
): Promise<{ failedCount: number }> {
  const { agentManager, agentStorage } = dependencies;
  let failedCount = 0;
  for (const child of selectSubagentsArchivedWith(parent, await agentStorage.listAll())) {
    try {
      await unarchiveAgentState(agentStorage, agentManager, child.id);
    } catch {
      failedCount += 1;
    }
  }
  return { failedCount };
}

/**
 * Bring an archived agent back to the active list without starting a turn, with the subagents its
 * archive took along. Restores its archived workspace first so clients can place the agent when it
 * reappears.
 */
export async function unarchiveAgentCommand(
  dependencies: UnarchiveAgentDependencies,
  agentId: string,
): Promise<UnarchiveAgentResult> {
  const record = await dependencies.agentStorage.get(agentId);
  if (!record || record.internal) {
    throw new AgentNotFoundError(agentId);
  }
  const workspace = record.workspaceId ? await dependencies.getWorkspace(record.workspaceId) : null;
  const directory = workspace?.cwd ?? record.cwd;
  const directoryExists = await dependencies.isDirectory(directory);

  // A workspace whose directory is gone stays archived: the app's workspace recovery
  // can recreate a removed worktree, and an unarchived record would only show it broken.
  const workspaceRestored = Boolean(workspace?.archivedAt && directoryExists);
  if (workspace && workspaceRestored) {
    await dependencies.restoreWorkspace(workspace);
  }
  const wasArchived = await unarchiveAgentState(
    dependencies.agentStorage,
    dependencies.agentManager,
    agentId,
  );
  const { failedCount } = wasArchived
    ? await unarchiveSubagentsArchivedWith(dependencies, record)
    : { failedCount: 0 };

  let warning: string | null = null;
  if (failedCount > 0) {
    warning = `${failedCount} of its subagents could not be restored and stay archived.`;
  }
  if (!directoryExists) {
    warning = `${warning ? `${warning} ` : ""}The agent's directory ${directory} no longer exists, so it cannot run until that directory exists again.`;
    if (workspace?.archivedAt) {
      warning += ` Its workspace ${workspace.workspaceId} stays archived; restore it from the app to recreate the worktree.`;
    }
  }

  return {
    agentId,
    wasArchived,
    workspaceId: workspace?.workspaceId ?? record.workspaceId ?? null,
    workspaceRestored,
    warning,
  };
}

export async function closeAgentCommand(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager">,
  agentId: string,
): Promise<void> {
  await dependencies.agentManager.closeAgent(agentId);
}

export interface UpdateAgentResult {
  accepted: boolean;
  error: string | null;
}

export async function updateAgentCommand(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager">,
  input: {
    agentId: string;
    name?: string;
    labels?: Record<string, string>;
  },
): Promise<UpdateAgentResult> {
  const title = input.name?.trim();
  const labels = input.labels && Object.keys(input.labels).length > 0 ? input.labels : undefined;

  if (!title && !labels) {
    return {
      accepted: false,
      error: "Nothing to update (provide name and/or labels)",
    };
  }

  await dependencies.agentManager.updateAgentMetadata(input.agentId, {
    ...(title ? { title } : {}),
    ...(labels ? { labels } : {}),
  });

  return {
    accepted: true,
    error: null,
  };
}

export interface DetachAgentResult {
  agentId: string;
  record: StoredAgentRecord;
  live: boolean;
  previousParentAgentId: string | null;
}

export async function detachAgentCommand(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager">,
  agentId: string,
): Promise<DetachAgentResult> {
  const result = await dependencies.agentManager.detachAgent(agentId);
  return {
    agentId,
    ...result,
  };
}

export async function setAgentModeCommand(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager">,
  input: {
    agentId: string;
    modeId: string;
    expectedProvider?: AgentProvider;
  },
): Promise<{ modeId: string; notice: AgentProviderNotice | null }> {
  const notice = await dependencies.agentManager.setAgentMode(
    input.agentId,
    input.modeId,
    input.expectedProvider ? { expectedProvider: input.expectedProvider } : undefined,
  );
  return { modeId: input.modeId, notice };
}
