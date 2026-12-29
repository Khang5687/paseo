import { getParentAddressFromLabels } from "@getpaseo/protocol/agent-labels";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useToast } from "@/contexts/toast-context";
import { useHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { toErrorMessage } from "@/utils/error-messages";
import {
  createArchiveFinishedSubagents,
  type ArchiveFinishedOutcome,
  type ArchiveFinishedProviderResult,
  type ArchiveFinishedState,
  type ArchiveFinishedSubagents,
  type ArchiveFinishedSubagentsDeps,
} from "./archive-finished";
import type { ProviderSubagentRow, SubagentRow } from "./select";

export type { ArchiveFinishedStatus } from "./archive-finished";

export interface UseArchiveFinishedSubagentsInput {
  serverId: string;
  parentAgentId: string;
  parentSubagentId?: string | null;
  rows: readonly SubagentRow[];
}

export interface UseArchiveFinishedThreadInput {
  serverId: string;
  /** Every same-workspace subagent of the thread, at any depth. */
  agentIds: ReadonlySet<string>;
  /** The thread's whole subagent tree: Paseo rows and provider rows. */
  rows: readonly SubagentRow[];
}

export interface ArchiveFinishedSubagentsCapability extends ArchiveFinishedState {
  archiveFinished: () => Promise<ArchiveFinishedOutcome>;
}

type HostRuntime = ReturnType<typeof useHostRuntimeStore>;

/** The archive side shared by the track and the thread; only the provider scope differs. */
function managedArchiveDeps(
  runtime: HostRuntime,
  reportError: (error: unknown) => void,
): Pick<
  ArchiveFinishedSubagentsDeps,
  "archiveManagedSubagentsBatch" | "whenManagedSubagentSettled" | "reportError"
> {
  return {
    archiveManagedSubagentsBatch: (items) => {
      runtime.setAgentArchiveDesiredBatch(
        items.map((item) => ({
          serverId: item.address.serverId,
          agentId: item.address.agentId,
          desired: "archived",
          onError: item.onError,
        })),
        { immediate: true },
      );
    },
    whenManagedSubagentSettled: (address) =>
      runtime.whenAgentArchiveSettled(address.serverId, address.agentId),
    reportError,
  };
}

/** Provider rows archive under the agent that owns them, so a thread archives once per owner. */
async function archiveProviderRowsByOwner(
  runtime: HostRuntime,
  serverId: string,
  rows: readonly ProviderSubagentRow[],
): Promise<ArchiveFinishedProviderResult> {
  const idsByOwner = new Map<string, string[]>();
  for (const row of rows) {
    const ids = idsByOwner.get(row.parentAgentId);
    if (ids) ids.push(row.id);
    else idsByOwner.set(row.parentAgentId, [row.id]);
  }
  const results = await Promise.all(
    [...idsByOwner].map(([owner, ids]) => runtime.archiveProviderSubagents(serverId, owner, ids)),
  );
  return {
    archivedIds: results.flatMap((result) => result.archivedIds),
    skippedIds: results.flatMap((result) => result.skippedIds),
    dismissedIds: results.flatMap((result) => result.dismissedIds),
    failures: results.flatMap((result) => result.failures),
  };
}

function useArchiveFinishedState(
  archiveFinished: ArchiveFinishedSubagents,
  rows: readonly SubagentRow[],
): ArchiveFinishedSubagentsCapability {
  const state = useSyncExternalStore(
    archiveFinished.subscribe,
    archiveFinished.getState,
    archiveFinished.getState,
  );

  useEffect(() => {
    archiveFinished.setRows(rows);
  }, [archiveFinished, rows]);

  return { ...state, archiveFinished: archiveFinished.archiveFinished };
}

/** Archive finished for one agent's direct children, from its subagent track. */
export function useArchiveFinishedSubagents({
  serverId,
  parentAgentId,
  parentSubagentId,
  rows,
}: UseArchiveFinishedSubagentsInput): ArchiveFinishedSubagentsCapability {
  const toast = useToast();
  const runtime = useHostRuntimeStore();
  const archiveFinished = useMemo<ArchiveFinishedSubagents>(
    () =>
      createArchiveFinishedSubagents([], {
        isInScope: (agent) => agent.parentAgentId === parentAgentId,
        getManagedSubagent: (address) => {
          const agent = useSessionStore
            .getState()
            .sessions[address.serverId]?.agents.get(address.agentId);
          if (!agent) return undefined;
          const parent = getParentAddressFromLabels(agent.labels, address.serverId);
          if (parent?.serverId !== serverId) return undefined;
          return { ...agent, parentAgentId: parent.agentId };
        },
        ...managedArchiveDeps(runtime, (error) => toast.error(toErrorMessage(error))),
        archiveProviderSubagents: (providerRows) =>
          runtime.archiveProviderSubagents(
            serverId,
            parentAgentId,
            providerRows.map((row) => row.id),
            { parentSubagentId },
          ),
      }),
    [parentAgentId, parentSubagentId, runtime, serverId, toast],
  );
  return useArchiveFinishedState(archiveFinished, rows);
}

/**
 * Archive finished for a whole sidebar thread: every idle or errored Paseo subagent at any depth
 * and every finished provider row. Same engine as the track's; only the scope differs.
 */
export function useArchiveFinishedThread({
  serverId,
  agentIds,
  rows,
}: UseArchiveFinishedThreadInput): ArchiveFinishedSubagentsCapability {
  const toast = useToast();
  const runtime = useHostRuntimeStore();
  const archiveFinished = useMemo<ArchiveFinishedSubagents>(
    () =>
      createArchiveFinishedSubagents([], {
        isInScope: (agent) => agentIds.has(agent.id),
        getManagedSubagent: (address) =>
          useSessionStore.getState().sessions[address.serverId]?.agents.get(address.agentId),
        ...managedArchiveDeps(runtime, (error) => toast.error(toErrorMessage(error))),
        archiveProviderSubagents: (providerRows) =>
          archiveProviderRowsByOwner(runtime, serverId, providerRows),
      }),
    [agentIds, runtime, serverId, toast],
  );
  return useArchiveFinishedState(archiveFinished, rows);
}
