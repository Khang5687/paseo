import { useMemo } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import { useFetchQuery } from "@/data/query";
import { useHostReaches, useHostReachesNow } from "@/hosts/use-host-reach";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import {
  fetchAggregatedSchedules,
  schedulesQueryBaseKey,
  type AggregateLoadState,
  type AggregatedSchedule,
  type ScheduleHostWarning,
  type ScheduleHostInput,
} from "@/schedules/aggregated-schedules";

export type {
  AggregateLoadState,
  AggregatedSchedule,
  ScheduleHostWarning,
} from "@/schedules/aggregated-schedules";

export function schedulesQueryKey(serverIds: readonly string[]) {
  return [...schedulesQueryBaseKey, [...serverIds].sort().join("|")] as const;
}

export interface UseSchedulesResult {
  loadState: AggregateLoadState<AggregatedSchedule>;
  hostWarnings: ScheduleHostWarning[];
  isError: boolean;
  error: Error | null;
  refetch: () => void;
  isRefetching: boolean;
}

/** What each host last answered, kept as long as the lists it went into. */
const lastAnswersByClient = new WeakMap<QueryClient, Map<string, readonly ScheduleSummary[]>>();

function lastAnswersOf(queryClient: QueryClient) {
  const kept =
    lastAnswersByClient.get(queryClient) ?? new Map<string, readonly ScheduleSummary[]>();
  lastAnswersByClient.set(queryClient, kept);
  return kept;
}

/** Every host's schedules, read again each time a screen opens. */
export function useSchedules(): UseSchedulesResult {
  return useScheduleList(useHosts(), { staleTimeMs: 5_000, refetchOnMount: "always" });
}

/**
 * One host's schedules, for a view beside each open agent. Heartbeat sync invalidates the list when
 * the host reports a change, so opening another agent reads the cache.
 */
export function useHostSchedules(serverId: string): UseSchedulesResult {
  const hosts = useHosts();
  const host = useMemo(
    () => hosts.filter((entry) => entry.serverId === serverId),
    [hosts, serverId],
  );
  return useScheduleList(host, { staleTimeMs: 60_000, refetchOnMount: true });
}

function useScheduleList(
  hosts: ReturnType<typeof useHosts>,
  freshness: { staleTimeMs: number; refetchOnMount: true | "always" },
): UseSchedulesResult {
  const runtime = getHostRuntimeStore();
  const queryClient = useQueryClient();
  const hostInputs = useMemo<ScheduleHostInput[]>(
    () => hosts.map((host) => ({ serverId: host.serverId, serverName: host.label })),
    [hosts],
  );
  const serverIds = useMemo(() => hostInputs.map((host) => host.serverId), [hostInputs]);
  const reachesNow = useHostReachesNow(serverIds);
  const reachKey = useMemo(
    () => serverIds.map((serverId) => reachesNow.get(serverId)).join("|"),
    [reachesNow, serverIds],
  );
  const reaches = useHostReaches(serverIds);

  const query = useFetchQuery({
    queryKey: [...schedulesQueryKey(serverIds), reachKey],
    queryFn: () =>
      fetchAggregatedSchedules({
        hosts: hostInputs,
        runtime,
        lastAnswers: lastAnswersOf(queryClient),
      }),
    dataShape: "list",
    ...freshness,
    // What a list holds for a host that is not here comes from that host's last answer. A later
    // drop has another one, so such a list is not kept for the next time.
    ...(serverIds.every((serverId) => reachesNow.get(serverId) === "here") ? {} : { gcTime: 0 }),
  });

  let loadState: AggregateLoadState<AggregatedSchedule>;
  if (query.data?.status === "loaded") {
    loadState = { status: "loaded", data: query.data.data };
  } else {
    // Not from the answer: one that is kept while the next is on its way is older than the reach.
    const isAway = serverIds.every((serverId) => reaches.get(serverId) === "away");
    loadState = { status: isAway ? "away" : "loading" };
  }

  return {
    loadState,
    hostWarnings: query.data?.status === "loaded" ? query.data.hostWarnings : [],
    isError: query.isError,
    error: query.error,
    refetch: () => {
      void query.refetch();
    },
    isRefetching: query.isRefetching,
  };
}
