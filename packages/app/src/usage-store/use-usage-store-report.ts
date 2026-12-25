import { useMemo } from "react";
import { useShallow } from "zustand/shallow";
import type { UsageStoreReport } from "@getpaseo/protocol/usage-store/schemas";
import { useFetchQuery } from "@/data/query";
import { hostSupportsFeature } from "@/runtime/host-features";
import {
  getHostRuntimeStore,
  useHostRegistryLoaded,
  useHostRuntimeConnectionStatuses,
  useHosts,
  useHostsOnFirstConnection,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import {
  usageStoreRangeStarts,
  usageStoreStatus,
  type UsageStoreRangeStarts,
  type UsageStoreStatus,
} from "./model";

const REFRESH_MS = 60_000;

export interface UsageStoreHost {
  serverId: string;
  label: string;
}

/**
 * The host whose daemon has the usage store, or null when none does. The store already holds
 * every machine's numbers, so one host answers for all; with several, the first in the host list.
 */
export function useUsageStoreHost(): UsageStoreHost | null {
  const hosts = useHosts();
  const supported = useSessionStore(
    useShallow((state) =>
      hosts.map((host) =>
        hostSupportsFeature(state.sessions[host.serverId]?.serverInfo, "usageStore"),
      ),
    ),
  );
  return useMemo(() => {
    const index = supported.indexOf(true);
    const host = index === -1 ? undefined : hosts[index];
    return host ? { serverId: host.serverId, label: host.label } : null;
  }, [hosts, supported]);
}

function usageStoreReportQueryKey(serverId: string, starts: UsageStoreRangeStarts) {
  return [
    "usage-store-report",
    serverId,
    starts.todayStartMs,
    starts.weekStartMs,
    starts.monthStartMs,
    starts.dayStartsMs[0] ?? 0,
  ] as const;
}

async function fetchUsageStoreReport(
  serverId: string,
  starts: UsageStoreRangeStarts,
): Promise<UsageStoreReport | null> {
  const client = getHostRuntimeStore().getClient(serverId);
  // The page shows this host as failed; the message itself is never shown.
  if (!client) throw new Error(`No connection to ${serverId}`);
  // The device's time zone turns the Taps tab's stored UTC hours into its own time of day.
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  return client.getUsageStoreReport({ ...starts, timeZone });
}

export interface UsageStoreReportState {
  host: UsageStoreHost | null;
  report: UsageStoreReport | null;
  loading: boolean;
  failed: boolean;
}

/** The usage store's report from the host that has it, refreshed each minute while mounted. */
export function useUsageStoreReport(): UsageStoreReportState {
  const host = useUsageStoreHost();
  const starts = usageStoreRangeStarts(new Date());
  const serverId = host?.serverId ?? "";
  const query = useFetchQuery({
    queryKey: usageStoreReportQueryKey(serverId, starts),
    queryFn: () => fetchUsageStoreReport(serverId, starts),
    enabled: host !== null,
    refetchInterval: REFRESH_MS,
    dataShape: "value",
    staleTimeMs: 10_000,
  });
  return {
    host,
    report: query.data ?? null,
    loading: host !== null && query.isPending,
    failed: query.isError,
  };
}

/** What the page says when it has no numbers, or that they are old; null when they are fresh. */
export function useUsageStoreStatus(report: UsageStoreReportState): UsageStoreStatus | null {
  const hosts = useHosts();
  const hostListLoaded = useHostRegistryLoaded();
  const serverIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const statuses = useHostRuntimeConnectionStatuses(serverIds);
  const connectingFirst = useHostsOnFirstConnection(serverIds);
  const answered = useSessionStore(
    useShallow((state) =>
      serverIds.filter((serverId) => Boolean(state.sessions[serverId]?.serverInfo)),
    ),
  );
  return usageStoreStatus({
    report,
    hostListLoaded,
    hosts: hosts.map(({ serverId, label }) => ({
      label,
      status: statuses.get(serverId) ?? "connecting",
      connectingFirst: connectingFirst.has(serverId),
      listed: answered.includes(serverId),
    })),
  });
}
