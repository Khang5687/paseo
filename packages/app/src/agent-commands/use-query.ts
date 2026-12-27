import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useHostQuery } from "@/data/host-query";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useShallow } from "zustand/shallow";
import {
  agentCommandsQueryKey,
  agentCommandQueryPolicy,
  type AgentCommandsDraftConfig,
} from "./cache";

// Commands change on disk (new skills, edited prompt files) without any daemon event, so the
// list revalidates each time the command menu opens after this long, for drafts and running
// agents alike. Cached rows stay visible while the refetch runs.
const COMMANDS_STALE_TIME = 10_000;
// A query that matches nothing may be looking for a command that landed after the last fetch.
// Refetch for it only when the cached list is older than this, so typing does not refetch per key.
const MISS_REVALIDATE_MIN_AGE = 3_000;

export interface AgentSlashCommandSubcommand {
  name: string;
  description?: string;
  usage?: string;
}

export interface AgentSlashCommand {
  name: string;
  description: string;
  argumentHint: string;
  kind?: string;
  aliases?: string[];
  subcommands?: AgentSlashCommandSubcommand[];
  /** Folder a skill loads from on the daemon host; absent on older daemons and for other providers. */
  sourcePath?: string;
}

export type DraftCommandConfig = AgentCommandsDraftConfig;

/** What a draft composer can list commands for, before an agent exists. */
export type DraftCommandTarget =
  | { status: "ready"; config: DraftCommandConfig }
  | { status: "needs-project" }
  | { status: "needs-provider" };

interface ListAgentCommandsOptions {
  agentId: string;
  draftConfig?: DraftCommandConfig;
}

export interface AgentCommandsClient {
  listCommands(options: ListAgentCommandsOptions): ReturnType<DaemonClient["listCommands"]>;
}

// COMPAT(dedupeListCommands): added in v0.17.0, remove after 2027-05-20 once daemon floor >= v0.17.0.
// One list for "none yet", so what depends on the commands does not change on every render.
const NO_SLASH_COMMANDS: AgentSlashCommand[] = [];

function dedupeSlashCommands(commands: readonly AgentSlashCommand[]): AgentSlashCommand[] {
  const seen = new Set<string>();
  const unique: AgentSlashCommand[] = [];
  for (const command of commands) {
    if (seen.has(command.name)) continue;
    seen.add(command.name);
    unique.push(command);
  }
  return unique;
}

export async function fetchAgentCommands(input: {
  client: AgentCommandsClient;
  agentId: string;
  draftConfig?: DraftCommandConfig;
}): Promise<AgentSlashCommand[]> {
  const response = await input.client.listCommands({
    agentId: input.agentId,
    draftConfig: input.draftConfig,
  });
  if (response.error) throw new Error(response.error);
  return dedupeSlashCommands(response.commands as AgentSlashCommand[]);
}

interface UseAgentCommandsQueryOptions {
  serverId: string;
  agentId: string;
  enabled?: boolean;
  draftConfig?: DraftCommandConfig;
}

export function useAgentCommandsQuery({
  serverId,
  agentId,
  enabled = true,
  draftConfig,
}: UseAgentCommandsQueryOptions) {
  const retainedPanelActive = useRetainedPanelActive();
  const panelActive = enabled && retainedPanelActive;
  const queryEnabled = panelActive && (Boolean(agentId) || Boolean(draftConfig));
  const { provider, cwd } = useSessionStore(
    useShallow((state) => {
      const agent =
        state.sessions[serverId]?.agents?.get(agentId) ??
        state.sessions[serverId]?.agentDetails?.get(agentId);
      return { provider: agent?.provider, cwd: agent?.cwd };
    }),
  );

  const queryClient = useQueryClient();
  const hostRuntime = useHostRuntimeStore();
  const query = useHostQuery({
    serverId,
    queryKey: agentCommandsQueryKey({ serverId, agentId, draftConfig }),
    read: async (hostClient) => fetchAgentCommands({ client: hostClient, agentId, draftConfig }),
    enabled: queryEnabled,
    dataShape: "value",
    meta: {
      agentCommandProvider: draftConfig?.provider ?? provider,
      agentCommandCwd: draftConfig?.cwd ?? cwd,
    },
    ...agentCommandQueryPolicy,
    staleTimeMs: COMMANDS_STALE_TIME,
    subscribed: panelActive,
    retry: 3,
    retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 5000),
  });

  // isPending is true when the query has never run yet (no cached data and not fetching)
  // isLoading is true when fetching and no data yet
  const isLoading = query.isPending || query.isLoading;
  const { refetch, isFetching, dataUpdatedAt } = query;

  const revalidateForMiss = useCallback(() => {
    if (!queryEnabled || isFetching || Date.now() - dataUpdatedAt < MISS_REVALIDATE_MIN_AGE) {
      return;
    }
    // A refetch runs even while the query is off, and fails while the host is away.
    if (hostRuntime.getSnapshot(serverId)?.connectionStatus !== "online") {
      return;
    }
    void refetch();
  }, [queryEnabled, isFetching, dataUpdatedAt, refetch, hostRuntime, serverId]);

  // Reset rather than refetch: a refetch keeps the error status while it runs, and the menu
  // shows loading for the retry.
  const retry = useCallback(() => {
    void queryClient.resetQueries({
      queryKey: agentCommandsQueryKey({ serverId, agentId, draftConfig }),
      exact: true,
    });
  }, [agentId, draftConfig, queryClient, serverId]);

  return {
    commands: query.data ?? NO_SLASH_COMMANDS,
    isLoading,
    isFetching,
    // A failed background refetch keeps the cached list; only a failed first load is an error.
    isError: query.isError && query.data === undefined,
    error: query.data === undefined ? query.error : null,
    revalidateForMiss,
    retry,
  };
}
